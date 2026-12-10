import { beforeEach, describe, expect, it, vi } from "vitest";

const execSyncMock = vi.hoisted(() => vi.fn());

const changelogMocks = vi.hoisted(() => ({
  generateChangelogEntry: vi.fn(),
  prependChangelog: vi.fn(),
}));

const conventionalCommitMocks = vi.hoisted(() => ({
  determineIncrement: vi.fn(),
  filterRevertedCommits: vi.fn((commits) => commits),
  groupCommitsByScope: vi.fn(),
  normalizeIncrement: vi.fn(),
  parseConventionalCommit: vi.fn(),
  splitScopes: (scope) =>
    scope
      ? scope
          .split(",")
          .map((part) => part.trim())
          .filter(Boolean)
      : [],
  UNCATEGORIZED_TYPE: "uncategorized",
}));

const gitMocks = vi.hoisted(() => ({
  // Pure tag-name helpers delegate to the real implementations (see vi.mock below).
  getPackageTagVersion: vi.fn(),
  commit: vi.fn(),
  createTag: vi.fn(),
  getCommitsSince: vi.fn(),
  getHeadCommit: vi.fn(),
  getLatestPackageTag: vi.fn(),
  getLatestTag: vi.fn(),
  getPushTarget: vi.fn(),
  getRemoteUrl: vi.fn(),
  isBranchTracked: vi.fn(),
  isGitRepository: vi.fn(),
  isWorkingTreeClean: vi.fn(),
  listPackageTags: vi.fn(),
  listTags: vi.fn(),
  normalizeRepoUrl: vi.fn(),
  push: vi.fn(),
  pushMonorepoRelease: vi.fn(),
  stageFiles: vi.fn(),
}));

const versionMocks = vi.hoisted(() => ({
  bumpVersion: vi.fn(),
  getCurrentVersion: vi.fn(),
  updateInternalDependencies: vi.fn(),
  writePackageVersion: vi.fn(),
}));

const workspaceMocks = vi.hoisted(() => ({
  getWorkspacePackages: vi.fn(),
  detectWorkspacePatterns: vi.fn(),
}));

vi.mock("../changelog.js", () => changelogMocks);
vi.mock("../conventional-commits.js", () => conventionalCommitMocks);
vi.mock("../git.js", async (importOriginal) => {
  const actual = await importOriginal();
  gitMocks.getPackageTagVersion.mockImplementation(actual.getPackageTagVersion);
  return gitMocks;
});
vi.mock("../version.js", () => versionMocks);
vi.mock("../workspace.js", () => workspaceMocks);
vi.mock("node:child_process", () => ({
  execSync: execSyncMock,
}));

import { release } from "../../index.js";

describe("semver-release/index", () => {
  beforeEach(() => {
    vi.clearAllMocks();

    gitMocks.getLatestTag.mockReturnValue("v1.0.0");
    gitMocks.getCommitsSince.mockReturnValue([{ hash: "abc", subject: "feat: x", body: "" }]);
    gitMocks.getHeadCommit.mockReturnValue("1234567890abcdef1234567890abcdef12345678");
    gitMocks.isGitRepository.mockReturnValue(true);
    gitMocks.isWorkingTreeClean.mockReturnValue(true);
    gitMocks.isBranchTracked.mockReturnValue(true);
    gitMocks.getRemoteUrl.mockReturnValue("https://github.com/org/repo.git");
    gitMocks.normalizeRepoUrl.mockReturnValue("https://github.com/org/repo");
    gitMocks.getPushTarget.mockReturnValue({ remote: "upstream", branch: "main" });
    gitMocks.listTags.mockReturnValue([]);

    conventionalCommitMocks.parseConventionalCommit.mockReturnValue({
      type: "feat",
      scope: null,
      breaking: false,
      message: "x",
    });
    conventionalCommitMocks.normalizeIncrement.mockReturnValue(null);
    conventionalCommitMocks.filterRevertedCommits.mockImplementation((commits) => commits);
    conventionalCommitMocks.determineIncrement.mockReturnValue("minor");

    versionMocks.getCurrentVersion.mockReturnValue("1.0.0");
    versionMocks.bumpVersion.mockReturnValue("1.1.0");

    changelogMocks.generateChangelogEntry.mockReturnValue("## 1.1.0 (2026-03-16)");
    execSyncMock.mockReset();
  });

  it("runs full release flow in non dry-run mode", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({ cwd: "/repo", ci: true });

    expect(gitMocks.getLatestTag).toHaveBeenCalledWith("/repo");
    expect(gitMocks.getCommitsSince).toHaveBeenCalledWith("v1.0.0", "/repo");
    expect(versionMocks.getCurrentVersion).toHaveBeenCalledWith("v1.0.0", "/repo");
    expect(versionMocks.bumpVersion).toHaveBeenCalledWith("1.0.0", "minor");
    const [versionArg, commitsArg, dateArg, compareUrlArg] = changelogMocks.generateChangelogEntry.mock.calls[0];
    expect(versionArg).toBe("1.1.0");
    expect(Array.isArray(commitsArg)).toBe(true);
    expect(dateArg).toBeInstanceOf(Date);
    expect(compareUrlArg).toBe("https://github.com/org/repo/compare/v1.0.0...v1.1.0");

    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.1.0", "/repo");
    expect(changelogMocks.prependChangelog).toHaveBeenCalledWith("## 1.1.0 (2026-03-16)", "/repo");

    expect(gitMocks.stageFiles).toHaveBeenCalledWith(["package.json", "CHANGELOG.md"], "/repo");
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): v1.1.0", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("v1.1.0", "/repo");
    expect(gitMocks.push).toHaveBeenCalledWith("/repo", ["v1.1.0"]);
    expect(consoleSpy).toHaveBeenCalledWith("🚀 Pushing commits and tags to remote (CI mode)...");
    expect(consoleSpy).toHaveBeenCalledWith("  - commit: 1234567890abcdef1234567890abcdef12345678");
    expect(consoleSpy).toHaveBeenCalledWith("  - tag: v1.1.0");

    consoleSpy.mockRestore();
  });

  it("supports explicit increment override", async () => {
    conventionalCommitMocks.normalizeIncrement.mockReturnValue("major");

    await release({ cwd: "/repo", increment: "major", ci: true });

    expect(conventionalCommitMocks.determineIncrement).not.toHaveBeenCalled();
    expect(versionMocks.bumpVersion).toHaveBeenCalledWith("1.0.0", "major");
  });

  it("does not mutate files or git in dry-run mode", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({ cwd: "/repo", dryRun: true, ci: true });

    expect(versionMocks.writePackageVersion).not.toHaveBeenCalled();
    expect(changelogMocks.prependChangelog).not.toHaveBeenCalled();
    expect(gitMocks.stageFiles).not.toHaveBeenCalled();
    expect(gitMocks.commit).not.toHaveBeenCalled();
    expect(gitMocks.createTag).not.toHaveBeenCalled();

    expect(consoleSpy).toHaveBeenCalled();
    consoleSpy.mockRestore();
  });

  it("creates prerelease tag when --pre-release flag is used", async () => {
    // existing rc tags for next version
    gitMocks.listTags.mockImplementation((pattern) => (pattern === "v1.1.0-rc*" ? ["v1.1.0-rc.1", "v1.1.0-rc.2"] : []));

    changelogMocks.generateChangelogEntry.mockReturnValue("## 1.1.0-rc.3 (2026-03-16)");

    await release({ cwd: "/repo", ci: true, preRelease: true });

    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.1.0-rc.3", "/repo");
    expect(changelogMocks.prependChangelog).toHaveBeenCalledWith("## 1.1.0-rc.3 (2026-03-16)", "/repo");
    expect(gitMocks.stageFiles).toHaveBeenCalledWith(["package.json", "CHANGELOG.md"], "/repo");
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): v1.1.0-rc.3", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("v1.1.0-rc.3", "/repo");
  });

  it("passes null compareUrl on first release (no previous tag)", async () => {
    gitMocks.getLatestTag.mockReturnValue(null);

    await release({ cwd: "/repo", ci: true });

    const [versionArg, commitsArg, dateArg, compareUrlArg] = changelogMocks.generateChangelogEntry.mock.calls[0];
    expect(versionArg).toBe("1.1.0");
    expect(Array.isArray(commitsArg)).toBe(true);
    expect(dateArg).toBeInstanceOf(Date);
    expect(compareUrlArg).toBeNull();
  });

  it("passes null compareUrl when repository URL cannot be normalized", async () => {
    gitMocks.normalizeRepoUrl.mockReturnValue(null);

    await release({ cwd: "/repo", ci: true });

    const [versionArg, commitsArg, dateArg, compareUrlArg] = changelogMocks.generateChangelogEntry.mock.calls[0];
    expect(versionArg).toBe("1.1.0");
    expect(Array.isArray(commitsArg)).toBe(true);
    expect(dateArg).toBeInstanceOf(Date);
    expect(compareUrlArg).toBeNull();
  });

  it("runs hooks.after:bump after writing files and before git steps", async () => {
    await release({
      cwd: "/repo",
      ci: true,
      hooks: { "after:bump": "node tools/bump-versions.js" },
    });

    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.1.0", "/repo");
    expect(changelogMocks.prependChangelog).toHaveBeenCalledWith("## 1.1.0 (2026-03-16)", "/repo");
    expect(execSyncMock).toHaveBeenCalledWith("node tools/bump-versions.js", {
      cwd: "/repo",
      env: process.env,
      shell: true,
      stdio: "inherit",
    });
    expect(gitMocks.stageFiles).toHaveBeenCalledWith(["."], "/repo");
  });

  it("throws a clear error when hooks.after:bump has an invalid shape", async () => {
    await expect(release({ cwd: "/repo", ci: true, hooks: { "after:bump": 123 } })).rejects.toThrow(
      "Invalid hooks.after:bump configuration",
    );
  });

  it("forces single-package release flow when monorepo is explicitly false", async () => {
    await release({ cwd: "/repo", ci: true, monorepo: false });

    expect(gitMocks.getLatestTag).toHaveBeenCalledWith("/repo");
    expect(workspaceMocks.getWorkspacePackages).not.toHaveBeenCalled();
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): v1.1.0", "/repo");
  });

  it("passes non-conventional commits to the changelog as uncategorized entries", async () => {
    gitMocks.getCommitsSince.mockReturnValue([{ hash: "abc1234", subject: "random commit without a type", body: "" }]);
    // parseConventionalCommit returns null for non-conventional subjects.
    conventionalCommitMocks.parseConventionalCommit.mockReturnValue(null);

    await release({ cwd: "/repo", ci: true });

    const [versionArg, commitsArg, dateArg, compareUrlArg] = changelogMocks.generateChangelogEntry.mock.calls[0];
    expect(versionArg).toBe("1.1.0");
    expect(commitsArg).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          type: "uncategorized",
          scope: null,
          breaking: false,
          message: "random commit without a type",
          hash: "abc1234",
        }),
      ]),
    );
    expect(dateArg).toBeInstanceOf(Date);
    expect(compareUrlArg).toBe("https://github.com/org/repo/compare/v1.0.0...v1.1.0");
  });

  it("filters reverted commit pairs before determining the bump and changelog", async () => {
    const fix = { hash: "fix", subject: "fix: bug fix", body: "" };
    gitMocks.getCommitsSince.mockReturnValue([
      fix,
      {
        hash: "revert",
        subject: 'Revert "feat: new feature"',
        body: "This reverts commit feature.",
      },
      { hash: "feature", subject: "feat: new feature", body: "" },
    ]);
    conventionalCommitMocks.filterRevertedCommits.mockReturnValue([fix]);
    conventionalCommitMocks.parseConventionalCommit.mockReturnValue({
      type: "fix",
      scope: null,
      breaking: false,
      message: "bug fix",
    });
    conventionalCommitMocks.determineIncrement.mockReturnValue("patch");
    versionMocks.bumpVersion.mockReturnValue("1.0.1");

    await release({ cwd: "/repo", ci: true });

    expect(conventionalCommitMocks.filterRevertedCommits).toHaveBeenCalledWith(
      gitMocks.getCommitsSince.mock.results[0].value,
    );
    expect(conventionalCommitMocks.determineIncrement).toHaveBeenCalledWith([
      expect.objectContaining({ type: "fix", hash: "fix" }),
    ]);
    expect(changelogMocks.generateChangelogEntry).toHaveBeenCalledWith(
      "1.0.1",
      [expect.objectContaining({ type: "fix", hash: "fix" })],
      expect.any(Date),
      expect.any(String),
    );
  });
});

describe("semver-release/index (monorepo)", () => {
  /** Two fake workspace packages used across monorepo tests. */
  const pkgA = { name: "@org/pkg-a", dir: "/repo/packages/pkg-a", version: "1.5.0" };
  const pkgB = { name: "@org/pkg-b", dir: "/repo/packages/pkg-b", version: "0.2.0" };

  /** Shared parsed commits for testing. */
  const commitScopedA = { type: "feat", scope: "pkg-a", breaking: false, message: "new feature", hash: "aaa" };
  const commitScopedB = { type: "fix", scope: "pkg-b", breaking: false, message: "bug fix", hash: "bbb" };

  beforeEach(() => {
    vi.clearAllMocks();

    gitMocks.getHeadCommit.mockReturnValue("1234567890abcdef1234567890abcdef12345678");
    gitMocks.isGitRepository.mockReturnValue(true);
    gitMocks.isWorkingTreeClean.mockReturnValue(true);
    gitMocks.isBranchTracked.mockReturnValue(true);
    gitMocks.getRemoteUrl.mockReturnValue("https://github.com/org/repo.git");
    gitMocks.normalizeRepoUrl.mockReturnValue("https://github.com/org/repo");
    gitMocks.getLatestPackageTag.mockReturnValue(null);
    gitMocks.listPackageTags.mockReturnValue([]);
    gitMocks.listTags.mockReturnValue([]);
    gitMocks.getPushTarget.mockReturnValue({ remote: "upstream", branch: "main" });

    workspaceMocks.detectWorkspacePatterns.mockReturnValue(["packages/*"]);
    workspaceMocks.getWorkspacePackages.mockReturnValue([pkgA, pkgB]);

    // Each package returns its own scoped commit
    gitMocks.getCommitsSince.mockImplementation((tag) => {
      if (tag === null || tag === "@org/pkg-a@1.5.0" || tag === "@org/pkg-b@0.2.0") {
        return [
          { hash: "aaa", subject: "feat(pkg-a): new feature", body: "" },
          { hash: "bbb", subject: "fix(pkg-b): bug fix", body: "" },
        ];
      }
      return [];
    });

    conventionalCommitMocks.parseConventionalCommit.mockImplementation((subject) => {
      if (subject.startsWith("feat(pkg-a)")) return commitScopedA;
      if (subject.startsWith("fix(pkg-b)")) return commitScopedB;
      return null;
    });

    conventionalCommitMocks.normalizeIncrement.mockReturnValue(null);
    conventionalCommitMocks.filterRevertedCommits.mockImplementation((commits) => commits);
    conventionalCommitMocks.determineIncrement.mockImplementation((commits) => {
      if (commits.some((c) => c.type === "feat")) return "minor";
      return "patch";
    });

    versionMocks.getCurrentVersion.mockImplementation((tag, dir) => {
      if (dir === pkgA.dir) return "1.5.0";
      if (dir === pkgB.dir) return "0.2.0";
      return "0.0.0";
    });
    versionMocks.bumpVersion.mockImplementation((version, increment) => {
      if (version === "1.5.0" && increment === "minor") return "1.6.0";
      if (version === "0.2.0" && increment === "patch") return "0.2.1";
      return "0.0.1";
    });

    changelogMocks.generateChangelogEntry.mockReturnValue("## changelog entry");
    execSyncMock.mockReset();
  });

  it("releases multiple packages in a single commit with per-package tags", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({ cwd: "/repo", ci: true, monorepo: true });

    // Should write version + changelog for each package
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.6.0", pkgA.dir);
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("0.2.1", pkgB.dir);
    expect(changelogMocks.prependChangelog).toHaveBeenCalledTimes(2);

    // Single commit
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): release 2 package(s)", "/repo");

    // Per-package tags
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-b@0.2.1", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledTimes(2);
    expect(gitMocks.pushMonorepoRelease).toHaveBeenCalledWith("/repo", ["@org/pkg-a@1.6.0", "@org/pkg-b@0.2.1"], {
      remote: "upstream",
      branch: "main",
    });
    expect(consoleSpy).toHaveBeenCalledWith("  - commit: 1234567890abcdef1234567890abcdef12345678");
    expect(consoleSpy).toHaveBeenCalledWith("  - tag: @org/pkg-a@1.6.0");
    expect(consoleSpy).toHaveBeenCalledWith("  - tag: @org/pkg-b@0.2.1");
    expect(gitMocks.createTag.mock.invocationCallOrder.at(-1)).toBeLessThan(
      gitMocks.pushMonorepoRelease.mock.invocationCallOrder[0],
    );

    // Files staged relative to repo root
    expect(gitMocks.stageFiles).toHaveBeenCalledWith(
      expect.arrayContaining(["packages/pkg-a/package.json", "packages/pkg-a/CHANGELOG.md"]),
      "/repo",
    );

    consoleSpy.mockRestore();
  });

  it("releases every package listed in a comma-separated commit scope", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    // A single commit targets both packages via a multi-scope.
    gitMocks.getCommitsSince.mockImplementation((tag) => {
      if (tag === null || tag === "@org/pkg-a@1.5.0" || tag === "@org/pkg-b@0.2.0") {
        return [{ hash: "ccc", subject: "feat(pkg-a,pkg-b): shared change", body: "" }];
      }
      return [];
    });
    conventionalCommitMocks.parseConventionalCommit.mockReturnValue({
      type: "feat",
      scope: "pkg-a,pkg-b",
      breaking: false,
      message: "shared change",
    });
    versionMocks.bumpVersion.mockImplementation((version, increment) => {
      if (version === "1.5.0" && increment === "minor") return "1.6.0";
      if (version === "0.2.0" && increment === "minor") return "0.3.0";
      return "0.0.1";
    });

    await release({ cwd: "/repo", ci: true, monorepo: true });

    // Both packages are released from the single multi-scope commit.
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.6.0", pkgA.dir);
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("0.3.0", pkgB.dir);
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-b@0.3.0", "/repo");
    expect(gitMocks.pushMonorepoRelease).toHaveBeenCalledWith("/repo", ["@org/pkg-a@1.6.0", "@org/pkg-b@0.3.0"], {
      remote: "upstream",
      branch: "main",
    });

    consoleSpy.mockRestore();
  });

  it("does not mutate files or git in dry-run mode", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({ cwd: "/repo", ci: true, dryRun: true, monorepo: true });

    expect(versionMocks.writePackageVersion).not.toHaveBeenCalled();
    expect(changelogMocks.prependChangelog).not.toHaveBeenCalled();
    expect(gitMocks.stageFiles).not.toHaveBeenCalled();
    expect(gitMocks.commit).not.toHaveBeenCalled();
    expect(gitMocks.createTag).not.toHaveBeenCalled();

    const output = consoleSpy.mock.calls.flat().join("\n");
    expect(output).toContain("dry-run");
    expect(output).toContain("pkg-a@1.6.0");
    expect(output).toContain("atomically push upstream/main and all package tags");

    consoleSpy.mockRestore();
  });

  it("skips packages with no scoped commits", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    // pkg-b has no commits after its tag
    gitMocks.getCommitsSince.mockImplementation((tag) => {
      if (tag === null || tag === "@org/pkg-a@1.5.0") {
        return [{ hash: "aaa", subject: "feat(pkg-a): new feature", body: "" }];
      }
      return [];
    });

    await release({ cwd: "/repo", ci: true, monorepo: true });

    expect(versionMocks.writePackageVersion).toHaveBeenCalledTimes(1);
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.6.0", pkgA.dir);
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0", "/repo");
    expect(gitMocks.createTag).not.toHaveBeenCalledWith(expect.stringContaining("pkg-b"), "/repo");

    consoleSpy.mockRestore();
  });

  it("forces selected package releases with their requested increments without scoped commits", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});
    gitMocks.getCommitsSince.mockReturnValue([]);

    await release({
      cwd: "/repo",
      ci: true,
      monorepo: true,
      packages: ["pkg-a:minor", "pkg-b:patch"],
    });

    expect(conventionalCommitMocks.determineIncrement).not.toHaveBeenCalled();
    expect(versionMocks.bumpVersion).toHaveBeenCalledWith("1.5.0", "minor");
    expect(versionMocks.bumpVersion).toHaveBeenCalledWith("0.2.0", "patch");
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.6.0", pkgA.dir);
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("0.2.1", pkgB.dir);

    consoleSpy.mockRestore();
  });

  it("uses per-package increments instead of commit detection or a global increment", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({
      cwd: "/repo",
      ci: true,
      monorepo: true,
      increment: "major",
      packages: ["pkg-a:patch", "pkg-b:minor"],
    });

    expect(versionMocks.bumpVersion).toHaveBeenCalledWith("1.5.0", "patch");
    expect(versionMocks.bumpVersion).toHaveBeenCalledWith("0.2.0", "minor");
    expect(conventionalCommitMocks.determineIncrement).not.toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  it("rejects invalid package increment selectors", async () => {
    await expect(release({ cwd: "/repo", ci: true, monorepo: true, packages: ["pkg-a:invalid"] })).rejects.toThrow(
      'Invalid package selector "pkg-a:invalid"',
    );
  });

  it("exits cleanly when no packages have scoped commits", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    gitMocks.getCommitsSince.mockReturnValue([]);

    await release({ cwd: "/repo", ci: true, monorepo: true });

    expect(versionMocks.writePackageVersion).not.toHaveBeenCalled();
    expect(gitMocks.commit).not.toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  it("creates pre-release tags per package", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    gitMocks.listPackageTags.mockImplementation((pkgName, pattern) => {
      if (pkgName === "@org/pkg-a" && pattern.startsWith("1.6.0-rc")) return ["@org/pkg-a@1.6.0-rc.1"];
      return [];
    });

    await release({ cwd: "/repo", ci: true, preRelease: true, monorepo: true });

    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0-rc.2", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-b@0.2.1-rc.1", "/repo");

    consoleSpy.mockRestore();
  });

  it("respects --packages filter and releases only selected packages", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({ cwd: "/repo", ci: true, packages: ["pkg-a"], monorepo: true });

    expect(workspaceMocks.detectWorkspacePatterns).toHaveBeenCalledWith("/repo");
    expect(workspaceMocks.getWorkspacePackages).toHaveBeenCalledWith("/repo", ["packages/*"]);
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.6.0", pkgA.dir);
    expect(versionMocks.writePackageVersion).not.toHaveBeenCalledWith(expect.anything(), pkgB.dir);
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0", "/repo");

    consoleSpy.mockRestore();
  });

  it("uses full package name tags for compare URL", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    gitMocks.getLatestPackageTag.mockImplementation((pkgName) => {
      if (pkgName === "@org/pkg-a") return "@org/pkg-a@1.5.0";
      return null;
    });

    await release({ cwd: "/repo", ci: true, monorepo: true });

    expect(gitMocks.getRemoteUrl).toHaveBeenCalledWith("/repo", "upstream");
    const [versionArg, commitsArg, dateArg, compareUrlArg] = changelogMocks.generateChangelogEntry.mock.calls[0];
    expect(versionArg).toBe("1.6.0");
    expect(Array.isArray(commitsArg)).toBe(true);
    expect(dateArg).toBeInstanceOf(Date);
    expect(compareUrlArg).toBe("https://github.com/org/repo/compare/@org/pkg-a@1.5.0...@org/pkg-a@1.6.0");

    consoleSpy.mockRestore();
  });

  it("discovers scoped <package-name>@<version> tags and tags new releases with the full package name", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    const latestTags = { "@org/pkg-a": "@org/pkg-a@1.5.0", "@org/pkg-b": "@org/pkg-b@0.2.0" };
    gitMocks.getLatestPackageTag.mockImplementation((pkgName) => latestTags[pkgName] ?? null);
    gitMocks.getCommitsSince.mockImplementation((tag) =>
      tag === "@org/pkg-a@1.5.0" || tag === "@org/pkg-b@0.2.0"
        ? [
            { hash: "aaa", subject: "feat(pkg-a): new feature", body: "" },
            { hash: "bbb", subject: "fix(pkg-b): bug fix", body: "" },
          ]
        : [],
    );

    await release({ cwd: "/repo", ci: true, monorepo: true });

    expect(gitMocks.getLatestPackageTag).toHaveBeenCalledWith("@org/pkg-a", "/repo");
    expect(gitMocks.getCommitsSince).toHaveBeenCalledWith("@org/pkg-a@1.5.0", "/repo");
    expect(gitMocks.getCommitsSince).not.toHaveBeenCalledWith(null, "/repo");
    expect(versionMocks.getCurrentVersion).toHaveBeenCalledWith("1.5.0", pkgA.dir);
    expect(versionMocks.getCurrentVersion).toHaveBeenCalledWith("0.2.0", pkgB.dir);
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-b@0.2.1", "/repo");
    const pkgACall = changelogMocks.generateChangelogEntry.mock.calls.find(([version]) => version === "1.6.0");
    expect(pkgACall[3]).toBe("https://github.com/org/repo/compare/@org/pkg-a@1.5.0...@org/pkg-a@1.6.0");

    consoleSpy.mockRestore();
  });

  it("reports scoped tag names in dry-run without mutating files or git", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    gitMocks.getLatestPackageTag.mockImplementation(
      (pkgName) => `${pkgName}@${pkgName.endsWith("a") ? "1.5.0" : "0.2.0"}`,
    );
    gitMocks.getCommitsSince.mockResolvedValue([
      { hash: "aaa", subject: "feat(pkg-a): new feature", body: "" },
      { hash: "bbb", subject: "fix(pkg-b): bug fix", body: "" },
    ]);

    await release({ cwd: "/repo", ci: true, dryRun: true, monorepo: true });

    expect(consoleSpy).toHaveBeenCalledWith("  - @org/pkg-a@1.6.0");
    expect(consoleSpy).toHaveBeenCalledWith("  - @org/pkg-b@0.2.1");
    expect(versionMocks.writePackageVersion).not.toHaveBeenCalled();
    expect(changelogMocks.prependChangelog).not.toHaveBeenCalled();
    expect(gitMocks.stageFiles).not.toHaveBeenCalled();
    expect(gitMocks.commit).not.toHaveBeenCalled();
    expect(gitMocks.createTag).not.toHaveBeenCalled();
    expect(gitMocks.pushMonorepoRelease).not.toHaveBeenCalled();

    consoleSpy.mockRestore();
  });

  it("runs hooks.after:bump and stages all changed files in monorepo mode", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({
      cwd: "/repo",
      ci: true,
      hooks: { "after:bump": ["node tools/bump-a.js", "node tools/bump-b.js"] },
      monorepo: true,
    });

    expect(execSyncMock).toHaveBeenNthCalledWith(1, "node tools/bump-a.js", {
      cwd: "/repo",
      env: process.env,
      shell: true,
      stdio: "inherit",
    });
    expect(execSyncMock).toHaveBeenNthCalledWith(2, "node tools/bump-b.js", {
      cwd: "/repo",
      env: process.env,
      shell: true,
      stdio: "inherit",
    });
    expect(gitMocks.stageFiles).toHaveBeenCalledWith(["."], "/repo");

    consoleSpy.mockRestore();
  });

  it("throws when --packages contains unknown package selectors", async () => {
    await expect(release({ cwd: "/repo", ci: true, monorepo: true, packages: ["unknown-pkg"] })).rejects.toThrow(
      "Package(s) not found in workspace: unknown-pkg",
    );
  });

  it("forces monorepo release flow when monorepo is explicitly true", async () => {
    await release({ cwd: "/repo", ci: true, monorepo: true });

    expect(workspaceMocks.getWorkspacePackages).toHaveBeenCalledWith("/repo", ["packages/*"]);
    expect(gitMocks.getLatestTag).not.toHaveBeenCalled();
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): release 2 package(s)", "/repo");
  });

  it("propagates a patch release to dependents when a dependency bumps", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    // pkg-a depends on pkg-b via the workspace protocol; only pkg-b has commits.
    workspaceMocks.getWorkspacePackages.mockReturnValue([
      { ...pkgA, internalDependencies: ["@org/pkg-b"] },
      { ...pkgB, internalDependencies: [] },
    ]);
    gitMocks.getCommitsSince.mockImplementation((tag) => {
      if (tag === null) return [{ hash: "bbb", subject: "fix(pkg-b): bug fix", body: "" }];
      return [];
    });
    versionMocks.bumpVersion.mockImplementation((version, increment) => {
      if (version === "0.2.0" && increment === "patch") return "0.2.1";
      if (version === "1.5.0" && increment === "patch") return "1.5.1";
      return "0.0.1";
    });

    await release({ cwd: "/repo", ci: true, monorepo: true });

    // pkg-b released from its own commit; pkg-a auto-added as a patch.
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("0.2.1", pkgB.dir);
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.5.1", pkgA.dir);
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-b@0.2.1", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.5.1", "/repo");
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): release 2 package(s)", "/repo");

    // Internal ranges are rewritten against every released version.
    expect(versionMocks.updateInternalDependencies).toHaveBeenCalledWith(
      { "@org/pkg-a": "1.5.1", "@org/pkg-b": "0.2.1" },
      pkgA.dir,
    );

    // The propagated package gets a changelog entry explaining the bump.
    const pkgACall = changelogMocks.generateChangelogEntry.mock.calls.find(([version]) => version === "1.5.1");
    expect(pkgACall?.[1]).toEqual([
      expect.objectContaining({ type: "chore", message: "update dependencies (pkg-b@0.2.1)" }),
    ]);

    consoleSpy.mockRestore();
  });

  it("propagates transitively through the dependency graph", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    // pkg-c → pkg-a → pkg-b. Only pkg-b has commits; pkg-a and pkg-c follow.
    const pkgC = { name: "@org/pkg-c", dir: "/repo/packages/pkg-c", version: "3.0.0" };
    workspaceMocks.getWorkspacePackages.mockReturnValue([
      { ...pkgA, internalDependencies: ["@org/pkg-b"] },
      { ...pkgB, internalDependencies: [] },
      { ...pkgC, internalDependencies: ["@org/pkg-a"] },
    ]);
    gitMocks.getCommitsSince.mockImplementation((tag) => {
      if (tag === null) return [{ hash: "bbb", subject: "fix(pkg-b): bug fix", body: "" }];
      return [];
    });
    versionMocks.getCurrentVersion.mockImplementation((_tag, dir) => {
      if (dir === pkgA.dir) return "1.5.0";
      if (dir === pkgB.dir) return "0.2.0";
      if (dir === pkgC.dir) return "3.0.0";
      return "0.0.0";
    });
    versionMocks.bumpVersion.mockImplementation((version, increment) => {
      if (version === "0.2.0" && increment === "patch") return "0.2.1";
      if (version === "1.5.0" && increment === "patch") return "1.5.1";
      if (version === "3.0.0" && increment === "patch") return "3.0.1";
      return "0.0.1";
    });

    await release({ cwd: "/repo", ci: true, monorepo: true });

    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-b@0.2.1", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.5.1", "/repo");
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-c@3.0.1", "/repo");
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): release 3 package(s)", "/repo");

    consoleSpy.mockRestore();
  });

  it("keeps a directly-released dependent's own bump instead of downgrading to patch", async () => {
    const consoleSpy = vi.spyOn(console, "info").mockImplementation(() => {});

    // pkg-a depends on pkg-b AND has its own feature commit (minor bump wins).
    workspaceMocks.getWorkspacePackages.mockReturnValue([
      { ...pkgA, internalDependencies: ["@org/pkg-b"] },
      { ...pkgB, internalDependencies: [] },
    ]);

    await release({ cwd: "/repo", ci: true, monorepo: true });

    // pkg-a keeps its minor bump (1.6.0), not a propagated patch.
    expect(versionMocks.writePackageVersion).toHaveBeenCalledWith("1.6.0", pkgA.dir);
    expect(gitMocks.createTag).toHaveBeenCalledWith("@org/pkg-a@1.6.0", "/repo");
    expect(gitMocks.commit).toHaveBeenCalledWith("chore(release): release 2 package(s)", "/repo");

    consoleSpy.mockRestore();
  });
});
