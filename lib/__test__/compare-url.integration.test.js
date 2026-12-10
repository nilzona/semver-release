import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateChangelogEntry, prependChangelog } from "../changelog.js";
import { getLatestTag, getRemoteUrl, normalizeRepoUrl } from "../git.js";

const tempDirs = [];

/**
 * Creates a temporary git repository and returns helpers to work with it.
 * @returns {{ dir: string, run: (...args: string[]) => string }}
 */
function createTempRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-compare-url-"));
  tempDirs.push(dir);
  const run = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  run("init");
  run("config", "user.email", "test@example.com");
  run("config", "user.name", "Test User");
  run("config", "commit.gpgsign", "false");
  run("config", "tag.gpgSign", "false");
  fs.writeFileSync(path.join(dir, "package.json"), JSON.stringify({ version: "1.0.0" }, null, 2), "utf8");
  return { dir, run };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("compare URL integration", () => {
  it("generates changelog with compare link using SSH GitHub remote", () => {
    const { dir, run } = createTempRepo();
    run("remote", "add", "origin", "git@github.com:org/repo.git");

    run("add", "package.json");
    run("commit", "-m", "chore: initial");
    run("tag", "v1.0.0");

    const prevTag = getLatestTag(dir);
    const newVersion = "1.1.0";
    const repoUrl = normalizeRepoUrl(getRemoteUrl(dir));
    const compareUrl = repoUrl && prevTag ? `${repoUrl}/compare/${prevTag}...v${newVersion}` : null;

    const entry = generateChangelogEntry(newVersion, [], new Date("2026-03-18T00:00:00Z"), compareUrl);
    prependChangelog(entry, dir);

    const changelog = fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## [1.1.0](https://github.com/org/repo/compare/v1.0.0...v1.1.0) (2026-03-18)");
  });

  it("generates changelog with compare link using HTTPS GitHub remote", () => {
    const { dir, run } = createTempRepo();
    run("remote", "add", "origin", "https://github.com/org/repo.git");

    run("add", "package.json");
    run("commit", "-m", "chore: initial");
    run("tag", "v1.0.0");

    const prevTag = getLatestTag(dir);
    const newVersion = "1.1.0";
    const repoUrl = normalizeRepoUrl(getRemoteUrl(dir));
    const compareUrl = repoUrl && prevTag ? `${repoUrl}/compare/${prevTag}...v${newVersion}` : null;

    const entry = generateChangelogEntry(newVersion, [], new Date("2026-03-18T00:00:00Z"), compareUrl);
    prependChangelog(entry, dir);

    const changelog = fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## [1.1.0](https://github.com/org/repo/compare/v1.0.0...v1.1.0) (2026-03-18)");
  });

  it("generates changelog with compare link for a GitLab remote", () => {
    const { dir, run } = createTempRepo();
    run("remote", "add", "origin", "git@gitlab.com:org/repo.git");

    run("add", "package.json");
    run("commit", "-m", "chore: initial");
    run("tag", "v1.0.0");

    const prevTag = getLatestTag(dir);
    const newVersion = "1.1.0";
    const repoUrl = normalizeRepoUrl(getRemoteUrl(dir));
    const compareUrl = repoUrl && prevTag ? `${repoUrl}/compare/${prevTag}...v${newVersion}` : null;

    const entry = generateChangelogEntry(newVersion, [], new Date("2026-03-18T00:00:00Z"), compareUrl);
    prependChangelog(entry, dir);

    const changelog = fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## [1.1.0](https://gitlab.com/org/repo/compare/v1.0.0...v1.1.0) (2026-03-18)");
  });

  it("generates changelog without link on first release (no previous tag)", () => {
    const { dir, run } = createTempRepo();
    run("remote", "add", "origin", "git@github.com:org/repo.git");

    run("add", "package.json");
    run("commit", "-m", "chore: initial");

    const prevTag = getLatestTag(dir); // null – no tags yet
    const newVersion = "1.0.0";
    const repoUrl = normalizeRepoUrl(getRemoteUrl(dir));
    const compareUrl = repoUrl && prevTag ? `${repoUrl}/compare/${prevTag}...v${newVersion}` : null;

    const entry = generateChangelogEntry(newVersion, [], new Date("2026-03-18T00:00:00Z"), compareUrl);
    prependChangelog(entry, dir);

    const changelog = fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## 1.0.0 (2026-03-18)");
    expect(changelog).not.toContain("[1.0.0]");
  });

  it("generates changelog without link when no remote is configured", () => {
    const { dir, run } = createTempRepo();
    // No remote added

    run("add", "package.json");
    run("commit", "-m", "chore: initial");
    run("tag", "v1.0.0");

    const prevTag = getLatestTag(dir);
    const newVersion = "1.1.0";
    const repoUrl = normalizeRepoUrl(getRemoteUrl(dir)); // null – no remote
    const compareUrl = repoUrl && prevTag ? `${repoUrl}/compare/${prevTag}...v${newVersion}` : null;

    const entry = generateChangelogEntry(newVersion, [], new Date("2026-03-18T00:00:00Z"), compareUrl);
    prependChangelog(entry, dir);

    const changelog = fs.readFileSync(path.join(dir, "CHANGELOG.md"), "utf8");
    expect(changelog).toContain("## 1.1.0 (2026-03-18)");
    expect(changelog).not.toContain("[1.1.0]");
  });
});
