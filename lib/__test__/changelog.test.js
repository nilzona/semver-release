import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { generateChangelogEntry, prependChangelog } from "../changelog.js";
import { SUPPORTED_COMMIT_TYPES } from "../conventional-commits.js";

const tempDirs = [];

function createTempDir() {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-changelog-"));
  tempDirs.push(cwd);
  return cwd;
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("lib/changelog", () => {
  it("generates grouped changelog sections", () => {
    const entry = generateChangelogEntry(
      "1.2.3",
      [
        { type: "feat", scope: "api", hash: "abcdef123456", message: "new endpoint" },
        { type: "fix", scope: null, hash: "123456abcdef", message: "null guard" },
        { type: "chore", scope: null, hash: "fff111222333", message: "deps" },
        { type: "docs", scope: null, hash: "abc", message: "ignored" },
      ],
      new Date("2026-03-16T00:00:00.000Z"),
    );

    expect(entry).toContain("## 1.2.3 (2026-03-16)");
    expect(entry).toContain("### Features");
    expect(entry).toContain("- abcdef1: api: new endpoint");
    expect(entry).toContain("### Bug Fixes");
    expect(entry).toContain("- 123456a: null guard");
    expect(entry).toContain("### Chore Work");
    expect(entry).toContain("- fff1112: deps");
    // Documentation is now included in changelog sections
    expect(entry).toContain("### Documentation");
    expect(entry).toContain("- abc: ignored");
  });

  it("adds fallback note when no supported conventional commits are present", () => {
    const entry = generateChangelogEntry("1.2.3", [], new Date("2026-03-16T00:00:00.000Z"));
    expect(entry).toContain("### Chore Work");
    expect(entry).toContain("No conventional commits found");
  });

  it("prepends to existing changelog", () => {
    const cwd = createTempDir();
    const changelogPath = path.join(cwd, "CHANGELOG.md");
    fs.writeFileSync(changelogPath, "## 1.0.0 (2026-01-01)\n\n- initial\n", "utf8");

    prependChangelog("## 1.1.0 (2026-02-01)\n\n- next", cwd);

    const actual = fs.readFileSync(changelogPath, "utf8");
    expect(actual.startsWith("## 1.1.0 (2026-02-01)")).toBe(true);
    expect(actual).toContain("## 1.0.0 (2026-01-01)");
  });

  it("creates changelog file when it does not exist", () => {
    const cwd = createTempDir();
    prependChangelog("## 1.0.0 (2026-03-16)", cwd);

    const changelogPath = path.join(cwd, "CHANGELOG.md");
    expect(fs.existsSync(changelogPath)).toBe(true);
    expect(fs.readFileSync(changelogPath, "utf8")).toContain("## 1.0.0 (2026-03-16)");
  });

  it("wraps version in a compare link when compareUrl is provided", () => {
    const url = "https://github.com/org/repo/compare/v1.0.0...v1.2.3";
    const entry = generateChangelogEntry("1.2.3", [], new Date("2026-03-16T00:00:00.000Z"), url);
    expect(entry).toContain(`## [1.2.3](${url}) (2026-03-16)`);
  });

  it("does not add a link when compareUrl is null", () => {
    const entry = generateChangelogEntry("1.2.3", [], new Date("2026-03-16T00:00:00.000Z"), null);
    expect(entry).toContain("## 1.2.3 (2026-03-16)");
    expect(entry).not.toContain("[1.2.3]");
  });

  it("does not add a link when compareUrl is omitted", () => {
    const entry = generateChangelogEntry("1.2.3", [], new Date("2026-03-16T00:00:00.000Z"));
    expect(entry).toContain("## 1.2.3 (2026-03-16)");
    expect(entry).not.toContain("[1.2.3]");
  });

  it("includes entries for every supported commit type", () => {
    const commits = SUPPORTED_COMMIT_TYPES.map((type, idx) => ({
      type,
      scope: null,
      hash: `${type}000000${idx}`,
      message: `msg-${type}`,
    }));

    const entry = generateChangelogEntry("2.0.0", commits, new Date("2026-03-17T00:00:00.000Z"));

    for (const type of SUPPORTED_COMMIT_TYPES) {
      expect(entry).toContain(`msg-${type}`);
    }
  });

  it("collects non-conventional commits under an Uncategorized section", () => {
    const entry = generateChangelogEntry(
      "1.2.3",
      [
        { type: "feat", scope: null, hash: "aaaaaaa1", message: "real feature" },
        { type: "uncategorized", scope: null, hash: "bbbbbbb2", message: "update stuff" },
        { type: "uncategorized", scope: null, hash: "ccccccc3", message: "wip random change" },
      ],
      new Date("2026-03-16T00:00:00.000Z"),
    );

    expect(entry).toContain("### Features");
    expect(entry).toContain("### Uncategorized");
    expect(entry).toContain("- bbbbbbb: update stuff");
    expect(entry).toContain("- ccccccc: wip random change");
  });

  it("renders the Uncategorized section after all conventional sections", () => {
    const entry = generateChangelogEntry(
      "1.2.3",
      [
        { type: "uncategorized", scope: null, hash: "u0000001", message: "no type here" },
        { type: "feat", scope: null, hash: "f0000002", message: "a feature" },
        { type: "revert", scope: null, hash: "r0000003", message: "a revert" },
      ],
      new Date("2026-03-16T00:00:00.000Z"),
    );

    expect(entry.indexOf("### Features")).toBeLessThan(entry.indexOf("### Uncategorized"));
    expect(entry.indexOf("### Reverts")).toBeLessThan(entry.indexOf("### Uncategorized"));
  });
});
