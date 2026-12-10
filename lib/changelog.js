import fs from "node:fs";
import path from "node:path";
import { SUPPORTED_COMMIT_TYPES, UNCATEGORIZED_TYPE } from "./conventional-commits.js";

const SECTION_TITLES = {
  build: "Build",
  chore: "Chore Work",
  ci: "Continuous Integration",
  docs: "Documentation",
  feat: "Features",
  fix: "Bug Fixes",
  perf: "Performance Improvements",
  refactor: "Refactorings",
  revert: "Reverts",
  style: "Code style",
  test: "Tests",
  [UNCATEGORIZED_TYPE]: "Uncategorized",
};

/**
 * Section order for changelog entries: every conventional type first (in its
 * configured importance order), with non-conventional commits collected last
 * under the "Uncategorized" section.
 */
const CHANGELOG_SECTIONS = [...SUPPORTED_COMMIT_TYPES, UNCATEGORIZED_TYPE];

/**
 * Formats one parsed commit into a changelog bullet line.
 * @param {{hash?: string, scope?: string | null, message: string}} commit - Parsed commit information.
 * @returns {string}
 */
function formatCommitLine(commit) {
  const hash = commit.hash ? commit.hash.slice(0, 7) : "unknown";
  if (commit.scope) {
    return `- ${hash}: ${commit.scope}: ${commit.message}`;
  }

  return `- ${hash}: ${commit.message}`;
}

/**
 * Builds a markdown changelog entry for a target version.
 * @param {string} version - New release version.
 * @param {Array<{type: string, scope?: string | null, hash?: string, message: string}>} commits - Parsed conventional commits.
 * @param {Date} [date=new Date()] - Date used in changelog heading.
 * @param {string | null} [compareUrl=null] - Optional GitHub compare URL; wraps version in a link when provided.
 * @returns {string}
 */
export function generateChangelogEntry(version, commits, date = new Date(), compareUrl = null) {
  const isoDate = date.toISOString().split("T")[0];
  const grouped = Object.fromEntries(CHANGELOG_SECTIONS.map((t) => [t, []]));

  for (const commit of commits) {
    if (grouped[commit.type]) {
      grouped[commit.type].push(commit);
    }
  }

  const versionText = compareUrl ? `[${version}](${compareUrl})` : version;
  const lines = [`## ${versionText} (${isoDate})`, ""];

  for (const type of CHANGELOG_SECTIONS) {
    const entries = grouped[type] || [];
    if (entries.length > 0) {
      lines.push(`### ${SECTION_TITLES[type] || type}`);
      lines.push("");
      lines.push(...entries.map(formatCommitLine));
      lines.push("");
    }
  }

  // If the release range has no commits at all, fall back to a placeholder note.
  const hasEntries = Object.values(grouped).some((arr) => arr.length > 0);
  if (!hasEntries) {
    lines.push(`### ${SECTION_TITLES.chore}`);
    lines.push("");
    lines.push("- No conventional commits found in this release range");
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Prepends a changelog entry to CHANGELOG.md in the target project directory.
 * @param {string} entry - Markdown changelog entry for the current release.
 * @param {string} [cwd=process.cwd()] - Target project directory.
 * @returns {void}
 */
export function prependChangelog(entry, cwd = process.cwd()) {
  const changelogPath = path.join(cwd, "CHANGELOG.md");
  const existing = fs.existsSync(changelogPath) ? fs.readFileSync(changelogPath, "utf8") : "";
  const content = `${entry.trimEnd()}\n\n${existing.trimStart()}`;
  fs.writeFileSync(changelogPath, content, "utf8");
}
