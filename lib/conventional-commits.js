/**
 *  All supported conventional commit types. They are ordered based on their typical importance for changelog generation, with more significant types listed first.
 *  This list is used for parsing commit messages and grouping them in the changelog.
 *  It can be customized to include only the types relevant for a specific project.
 *  The ordering also determines the section order in the generated changelog entries.
 *  Types not included in this list will be ignored when parsing commits for release notes.
 *  See https://www.conventionalcommits.org/en/v1.0.0/#specification for more details on conventional commit types.
 */
export const SUPPORTED_COMMIT_TYPES = [
  "feat",
  "fix",
  "perf",
  "refactor",
  "docs",
  "style",
  "test",
  "build",
  "ci",
  "chore",
  "revert",
];

/**
 * Type assigned to commits that do not follow the conventional-commit format.
 * Instead of being dropped, these are surfaced in the changelog under a
 * dedicated "Uncategorized" section. It is intentionally kept out of
 * `SUPPORTED_COMMIT_TYPES` so it never participates in commit parsing or the
 * version-bump decision.
 */
export const UNCATEGORIZED_TYPE = "uncategorized";

const CONVENTIONAL_COMMIT_RE = new RegExp(`^(${SUPPORTED_COMMIT_TYPES.join("|")})(\\(([^)]+)\\))?(!)?:\\s+(.+)$`);
const STANDARD_REVERT_SUBJECT_RE = /^Revert ".+"$/;
const REVERTED_COMMIT_RE = /^This reverts commit ([0-9a-f]{7,64})\.$/im;

/**
 * Removes standard Git revert commits together with their targets when both
 * occur in the release range. Commits must be ordered newest first, as returned
 * by `git log`; this also handles a revert of a revert by retaining the
 * originally reverted commit.
 * @param {Array<{hash: string, subject: string, body: string}>} commits
 * @returns {Array<{hash: string, subject: string, body: string}>}
 */
export function filterRevertedCommits(commits) {
  const excludedHashes = new Set();

  for (let index = 0; index < commits.length; index += 1) {
    const commit = commits[index];
    const commitHash = commit.hash.toLowerCase();
    if (excludedHashes.has(commitHash) || !STANDARD_REVERT_SUBJECT_RE.test(commit.subject)) {
      continue;
    }

    const revertedHash = REVERTED_COMMIT_RE.exec(commit.body)?.[1]?.toLowerCase();
    if (!revertedHash) {
      continue;
    }

    const matchingTargets = commits
      .slice(index + 1)
      .filter(
        (candidate) =>
          !excludedHashes.has(candidate.hash.toLowerCase()) && candidate.hash.toLowerCase().startsWith(revertedHash),
      );

    if (matchingTargets.length === 1) {
      excludedHashes.add(commitHash);
      excludedHashes.add(matchingTargets[0].hash.toLowerCase());
    }
  }

  return commits.filter((commit) => !excludedHashes.has(commit.hash.toLowerCase()));
}

/**
 * Parses one commit message according to the conventional commit pattern.
 * @param {string} subject - Commit subject line.
 * @param {string} [body=""] - Commit body text.
 * @returns {{type: string, scope: string | null, breaking: boolean, message: string} | null}
 */
export function parseConventionalCommit(subject, body = "") {
  const match = CONVENTIONAL_COMMIT_RE.exec(subject || "");
  if (!match) {
    return null;
  }

  const [, type, , scope = null, bangMarker, message] = match;
  const isBreakingInBody = /(^|\n)BREAKING CHANGE:\s+/m.test(body);

  return {
    type,
    scope,
    breaking: Boolean(bangMarker) || isBreakingInBody,
    message: message.trim(),
  };
}

/**
 * Splits a commit scope into its individual package scopes. A single commit may
 * target multiple packages by listing them comma-separated (e.g. "pkg-a,pkg-b").
 * Whitespace around each entry is trimmed and empty entries are discarded.
 * @param {string | null | undefined} scope
 * @returns {string[]}
 */
export function splitScopes(scope) {
  if (!scope) return [];
  return scope
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
}

/**
 * Determines semantic version bump level from parsed conventional commits.
 * @param {Array<{type: string, breaking: boolean}>} commits - Parsed conventional commits.
 * @returns {"major" | "minor" | "patch"}
 */
export function determineIncrement(commits) {
  if (commits.some((commit) => commit.breaking)) {
    return "major";
  }

  if (commits.some((commit) => commit.type === "feat")) {
    return "minor";
  }

  return "patch";
}

/**
 * Groups parsed conventional commits by scope.
 * Commits without a scope are placed under the key `null`.
 * @param {Array<{type: string, scope: string|null, breaking: boolean, message: string, hash: string}>} commits
 * @returns {Map<string|null, Array<{type: string, scope: string|null, breaking: boolean, message: string, hash: string}>>}
 */
export function groupCommitsByScope(commits) {
  /** @type {Map<string|null, Array<{type: string, scope: string|null, breaking: boolean, message: string, hash: string}>>} */
  const map = new Map();
  for (const commit of commits) {
    const scope = commit.scope ?? null;
    if (!map.has(scope)) {
      map.set(scope, []);
    }
    map.get(scope).push(commit);
  }
  return map;
}

/**
 * Normalizes increment override values, returning null for unsupported values.
 * @param {unknown} value - User-provided increment override.
 * @returns {"major" | "minor" | "patch" | null}
 */
export function normalizeIncrement(value) {
  if (value === "major" || value === "minor" || value === "patch") {
    return value;
  }

  return null;
}
