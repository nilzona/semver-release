import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getLatestPackageTag, getLatestTag, listTags } from "../git.js";

const tempDirs = [];

/**
 * Creates a repository where `main` has moved on past a maintenance branch:
 * v1.0.0 (shared) -> main gets v2.0.0, branch release/1.0.x gets v1.0.1.
 * @returns {{ dir: string, git: (...args: string[]) => string }}
 */
function createDivergedRepo() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-tags-"));
  tempDirs.push(dir);
  const git = (...args) => execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test User");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");
  git("commit", "--quiet", "--allow-empty", "-m", "chore: initial");
  git("tag", "v1.0.0");
  git("tag", "@scope/pkg@1.0.0");
  git("branch", "release/1.0.x");
  git("commit", "--quiet", "--allow-empty", "-m", "feat: next");
  git("tag", "v2.0.0");
  git("tag", "@scope/pkg@2.0.0");
  git("checkout", "--quiet", "release/1.0.x");
  git("commit", "--quiet", "--allow-empty", "-m", "fix: patch");
  git("tag", "v1.0.1");
  git("checkout", "--quiet", "main");
  return { dir, git };
}

afterEach(() => {
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("latest tag on diverged branches", () => {
  it("uses the highest tag reachable from the checked out branch", () => {
    const { dir, git } = createDivergedRepo();
    expect(getLatestTag(dir)).toBe("v2.0.0");

    git("checkout", "--quiet", "release/1.0.x");
    expect(getLatestTag(dir)).toBe("v1.0.1");
  });

  it("does not pick a higher tag that only exists on another branch", () => {
    const { dir, git } = createDivergedRepo();
    git("checkout", "--quiet", "release/1.0.x");
    git("tag", "-d", "v1.0.1");
    expect(getLatestTag(dir)).toBe("v1.0.0");
  });

  it("resolves the latest package tag from reachable tags only", () => {
    const { dir, git } = createDivergedRepo();
    expect(getLatestPackageTag("@scope/pkg", dir)).toBe("@scope/pkg@2.0.0");

    git("checkout", "--quiet", "release/1.0.x");
    expect(getLatestPackageTag("@scope/pkg", dir)).toBe("@scope/pkg@1.0.0");
  });

  it("still lists tags from every branch when asked for all of them", () => {
    const { dir, git } = createDivergedRepo();
    git("checkout", "--quiet", "release/1.0.x");
    expect(listTags("v*", dir).toSorted()).toEqual(["v1.0.0", "v1.0.1", "v2.0.0"]);
    expect(listTags("v*", dir, { reachable: true }).toSorted()).toEqual(["v1.0.0", "v1.0.1"]);
  });
});
