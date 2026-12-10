import { describe, expect, it } from "vitest";
import {
  determineIncrement,
  filterRevertedCommits,
  groupCommitsByScope,
  normalizeIncrement,
  parseConventionalCommit,
  splitScopes,
  SUPPORTED_COMMIT_TYPES,
} from "../conventional-commits.js";

describe("lib/conventional-commits", () => {
  describe("filterRevertedCommits", () => {
    const feature = {
      hash: "1111111111111111111111111111111111111111",
      subject: "feat: new feature",
      body: "",
    };
    const fix = {
      hash: "2222222222222222222222222222222222222222",
      subject: "fix: bug fix",
      body: "",
    };

    it("removes a standard revert and its target from the release range", () => {
      const revert = {
        hash: "3333333333333333333333333333333333333333",
        subject: 'Revert "feat: new feature"',
        body: `This reverts commit ${feature.hash}.`,
      };

      expect(filterRevertedCommits([fix, revert, feature])).toEqual([fix]);
    });

    it("keeps a revert when its target is outside the release range", () => {
      const revert = {
        hash: "3333333333333333333333333333333333333333",
        subject: 'Revert "feat: previously released feature"',
        body: "This reverts commit aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa.",
      };

      expect(filterRevertedCommits([fix, revert])).toEqual([fix, revert]);
    });

    it("does not trust a revert-looking subject without the standard body", () => {
      const revert = {
        hash: "3333333333333333333333333333333333333333",
        subject: 'Revert "feat: new feature"',
        body: "This does not identify a reverted commit.",
      };

      expect(filterRevertedCommits([revert, feature])).toEqual([revert, feature]);
    });

    it("retains the original commit when a revert is itself reverted", () => {
      const firstRevert = {
        hash: "3333333333333333333333333333333333333333",
        subject: 'Revert "feat: new feature"',
        body: `This reverts commit ${feature.hash}.`,
      };
      const secondRevert = {
        hash: "4444444444444444444444444444444444444444",
        subject: 'Revert "Revert \\"feat: new feature\\""',
        body: `This reverts commit ${firstRevert.hash}.`,
      };

      expect(filterRevertedCommits([secondRevert, firstRevert, feature])).toEqual([feature]);
    });
  });

  describe("parseConventionalCommit", () => {
    it("parses conventional commit with scope", () => {
      expect(parseConventionalCommit("feat(parser): add support", "")).toEqual({
        type: "feat",
        scope: "parser",
        breaking: false,
        message: "add support",
      });
    });

    it("marks breaking change when ! marker is present", () => {
      expect(parseConventionalCommit("feat!: redesign api", "")).toEqual({
        type: "feat",
        scope: null,
        breaking: true,
        message: "redesign api",
      });
    });

    it("marks breaking change from body marker", () => {
      expect(parseConventionalCommit("fix: edge case", "some text\nBREAKING CHANGE: changes output")).toEqual({
        type: "fix",
        scope: null,
        breaking: true,
        message: "edge case",
      });
    });

    it("captures a comma-separated multi-package scope verbatim", () => {
      expect(parseConventionalCommit("feat(pkg-a,pkg-b): shared change", "")).toEqual({
        type: "feat",
        scope: "pkg-a,pkg-b",
        breaking: false,
        message: "shared change",
      });
    });

    it("returns null for non conventional commit", () => {
      expect(parseConventionalCommit("update dependencies", "")).toBeNull();
    });

    it("supports all configured commit types", () => {
      for (const type of SUPPORTED_COMMIT_TYPES) {
        expect(parseConventionalCommit(`${type}: valid message`, "")).toEqual({
          type,
          scope: null,
          breaking: false,
          message: "valid message",
        });
      }
    });
  });

  describe("determineIncrement", () => {
    it("returns major when there is a breaking change", () => {
      expect(determineIncrement([{ type: "feat", breaking: true }])).toBe("major");
    });

    it("returns minor when there is a feat but no breaking", () => {
      expect(determineIncrement([{ type: "feat", breaking: false }])).toBe("minor");
    });

    it("returns patch as default", () => {
      expect(determineIncrement([{ type: "chore", breaking: false }])).toBe("patch");
      expect(determineIncrement([])).toBe("patch");
    });
  });

  describe("normalizeIncrement", () => {
    it("keeps valid values", () => {
      expect(normalizeIncrement("major")).toBe("major");
      expect(normalizeIncrement("minor")).toBe("minor");
      expect(normalizeIncrement("patch")).toBe("patch");
    });

    it("returns null for invalid values", () => {
      expect(normalizeIncrement(undefined)).toBeNull();
      expect(normalizeIncrement("foo")).toBeNull();
    });
  });

  describe("splitScopes", () => {
    it("returns a single-element array for one scope", () => {
      expect(splitScopes("pkg-a")).toEqual(["pkg-a"]);
    });

    it("splits a comma-separated scope into its entries", () => {
      expect(splitScopes("pkg-a,pkg-b")).toEqual(["pkg-a", "pkg-b"]);
    });

    it("trims whitespace and drops empty entries", () => {
      expect(splitScopes("pkg-a, pkg-b ,")).toEqual(["pkg-a", "pkg-b"]);
    });

    it("returns an empty array for null, undefined, or empty scope", () => {
      expect(splitScopes(null)).toEqual([]);
      expect(splitScopes(undefined)).toEqual([]);
      expect(splitScopes("")).toEqual([]);
    });
  });

  describe("groupCommitsByScope", () => {
    it("groups commits by their scope", () => {
      const commits = [
        { type: "feat", scope: "api", breaking: false, message: "new endpoint", hash: "aaa" },
        { type: "fix", scope: "api", breaking: false, message: "null guard", hash: "bbb" },
        { type: "chore", scope: "cli", breaking: false, message: "cleanup", hash: "ccc" },
      ];

      const grouped = groupCommitsByScope(commits);
      expect(grouped.get("api")).toHaveLength(2);
      expect(grouped.get("cli")).toHaveLength(1);
      expect(grouped.has(null)).toBe(false);
    });

    it("places commits without a scope under the null key", () => {
      const commits = [
        { type: "fix", scope: null, breaking: false, message: "typo", hash: "aaa" },
        { type: "chore", scope: null, breaking: false, message: "deps", hash: "bbb" },
      ];

      const grouped = groupCommitsByScope(commits);
      expect(grouped.get(null)).toHaveLength(2);
      expect(grouped.size).toBe(1);
    });

    it("handles a mix of scoped and unscoped commits", () => {
      const commits = [
        { type: "feat", scope: "ui", breaking: false, message: "button", hash: "aaa" },
        { type: "fix", scope: null, breaking: false, message: "typo", hash: "bbb" },
        { type: "refactor", scope: "ui", breaking: false, message: "cleanup", hash: "ccc" },
      ];

      const grouped = groupCommitsByScope(commits);
      expect(grouped.get("ui")).toHaveLength(2);
      expect(grouped.get(null)).toHaveLength(1);
      expect(grouped.size).toBe(2);
    });

    it("returns an empty map for an empty input array", () => {
      expect(groupCommitsByScope([])).toEqual(new Map());
    });

    it("preserves commit order within each scope group", () => {
      const commits = [
        { type: "fix", scope: "core", breaking: false, message: "first", hash: "aaa" },
        { type: "feat", scope: "core", breaking: false, message: "second", hash: "bbb" },
      ];

      const grouped = groupCommitsByScope(commits);
      const coreCommits = grouped.get("core") ?? [];
      expect(coreCommits[0].hash).toBe("aaa");
      expect(coreCommits[1].hash).toBe("bbb");
    });
  });
});
