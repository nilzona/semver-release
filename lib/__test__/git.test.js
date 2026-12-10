import { beforeEach, describe, expect, it, vi } from "vitest";

import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";

const execFileSyncMock = vi.hoisted(() => vi.fn());
const spawnMock = vi.hoisted(() => vi.fn());

vi.mock("node:child_process", () => ({
  execFileSync: execFileSyncMock,
  spawn: spawnMock,
}));

/**
 * Creates a fake child process that emits the given stdout chunks, stderr and exit code.
 * @param {{ stdout?: string[], stderr?: string, code?: number }} [options]
 * @returns {EventEmitter & { stdout: PassThrough, stderr: PassThrough }}
 */
function fakeChild({ stdout = [], stderr = "", code = 0 } = {}) {
  const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
  setImmediate(() => {
    for (const chunk of stdout) child.stdout.write(chunk);
    child.stdout.end();
    child.stderr.end(stderr);
    setImmediate(() => child.emit("close", code, null));
  });
  return child;
}

import {
  commit,
  compareVersions,
  createTag,
  getCommitsSince,
  getHeadCommit,
  getLatestPackageTag,
  getLatestTag,
  getPackageTagVersion,
  getPushTarget,
  getRemoteUrl,
  listPackageTags,
  normalizeRepoUrl,
  push,
  pushMonorepoRelease,
  stageFiles,
} from "../git.js";

describe("lib/git", () => {
  beforeEach(() => {
    execFileSyncMock.mockReset();
    spawnMock.mockReset();
  });

  it("returns latest tag or null", () => {
    execFileSyncMock.mockReturnValueOnce("v2.0.0\nv1.0.0\n");
    expect(getLatestTag("/repo")).toBe("v2.0.0");
    expect(execFileSyncMock.mock.calls[0][1]).toEqual(["tag", "--list", "v*", "--merged", "HEAD", "--sort=-v:refname"]);

    execFileSyncMock.mockReturnValueOnce("\n");
    expect(getLatestTag("/repo")).toBeNull();
  });

  it("parses commits since tag", async () => {
    spawnMock.mockReturnValueOnce(
      fakeChild({ stdout: ["abc123\x1ffeat(api): add endpoint\x1fbody text\x1edef456\x1ffix: bug\x1f\x1e"] }),
    );

    await expect(getCommitsSince("v1.2.0", "/repo")).resolves.toEqual([
      { hash: "abc123", subject: "feat(api): add endpoint", body: "body text" },
      { hash: "def456", subject: "fix: bug", body: "" },
    ]);

    expect(spawnMock).toHaveBeenCalledWith(
      "git",
      expect.arrayContaining(["log", "--no-merges", "v1.2.0..HEAD"]),
      expect.objectContaining({ cwd: "/repo" }),
    );
    expect(execFileSyncMock).not.toHaveBeenCalled();
  });

  it("excludes merge commits and uses full history when tag is missing", async () => {
    spawnMock.mockReturnValueOnce(fakeChild());
    await expect(getCommitsSince(null, "/repo")).resolves.toEqual([]);
    expect(spawnMock).toHaveBeenCalledWith(
      "git",
      ["log", "--no-merges", expect.stringMatching(/^--format=/)],
      expect.objectContaining({ cwd: "/repo" }),
    );
  });

  it("reassembles commit records split across stream chunks", async () => {
    spawnMock.mockReturnValueOnce(
      fakeChild({ stdout: ["abc1", "23\x1ffeat: one\x1fline 1\nli", "ne 2\x1e\nd", "ef456\x1ffix: two\x1f\x1e\n"] }),
    );

    await expect(getCommitsSince(null, "/repo")).resolves.toEqual([
      { hash: "abc123", subject: "feat: one", body: "line 1\nline 2" },
      { hash: "def456", subject: "fix: two", body: "" },
    ]);
  });

  it("rejects with git stderr when git log fails", async () => {
    spawnMock.mockReturnValueOnce(fakeChild({ stderr: "fatal: bad revision 'x..HEAD'\n", code: 128 }));
    await expect(getCommitsSince("x", "/repo")).rejects.toThrow("git log failed: fatal: bad revision 'x..HEAD'");
  });

  it("rejects when git cannot be spawned", async () => {
    const child = Object.assign(new EventEmitter(), { stdout: new PassThrough(), stderr: new PassThrough() });
    spawnMock.mockReturnValueOnce(child);
    const promise = getCommitsSince(null, "/repo");
    child.emit("error", Object.assign(new Error("spawn git ENOENT"), { code: "ENOENT" }));
    await expect(promise).rejects.toThrow("spawn git ENOENT");
  });

  it("returns the current HEAD commit", () => {
    execFileSyncMock.mockReturnValueOnce("1234567890abcdef1234567890abcdef12345678\n");

    expect(getHeadCommit("/repo")).toBe("1234567890abcdef1234567890abcdef12345678");
    expect(execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["rev-parse", "HEAD"],
      expect.objectContaining({ cwd: "/repo" }),
    );
  });

  it("runs stage/commit/tag commands", () => {
    execFileSyncMock.mockReturnValue("");

    stageFiles(["package.json", "CHANGELOG.md"], "/repo");
    commit("chore(release): v1.0.0", "/repo");
    createTag("v1.0.0", "/repo");

    expect(execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["add", "package.json", "CHANGELOG.md"],
      expect.objectContaining({ cwd: "/repo" }),
    );
    expect(execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["commit", "-m", "chore(release): v1.0.0"],
      expect.objectContaining({ cwd: "/repo" }),
    );
    expect(execFileSyncMock).toHaveBeenCalledWith("git", ["tag", "v1.0.0"], expect.objectContaining({ cwd: "/repo" }));
  });

  it("resolves the normal tracked push remote and destination", () => {
    execFileSyncMock.mockImplementation((_command, args) => {
      if (args[0] === "symbolic-ref") return "release-work";
      if (args[0] === "config" && args[2] === "branch.release-work.remote") return "upstream";
      if (args[0] === "push") {
        return "To example\n=\trefs/heads/release-work:refs/heads/releases/next\t[up to date]\nDone";
      }
      throw new Error("config not set");
    });

    expect(getPushTarget("/repo")).toEqual({ remote: "upstream", branch: "releases/next" });
    expect(execFileSyncMock).toHaveBeenCalledWith(
      "git",
      ["push", "--dry-run", "--porcelain", "--no-verify", "upstream"],
      expect.objectContaining({ cwd: "/repo" }),
    );
  });

  it("prefers branch.pushRemote and preserves its default destination", () => {
    execFileSyncMock.mockImplementation((_command, args) => {
      if (args[0] === "symbolic-ref") return "release-work";
      if (args[0] === "config" && args[2] === "branch.release-work.pushRemote") return "fork";
      if (args[0] === "push") {
        return "To example\n*\trefs/heads/release-work:refs/heads/release-work\t[new branch]\nDone";
      }
      throw new Error("unexpected command");
    });

    expect(getPushTarget("/repo")).toEqual({ remote: "fork", branch: "release-work" });
    expect(execFileSyncMock).not.toHaveBeenCalledWith(
      "git",
      ["config", "--get", "remote.pushDefault"],
      expect.anything(),
    );
  });

  it("prefers remote.pushDefault over branch.remote", () => {
    execFileSyncMock.mockImplementation((_command, args) => {
      if (args[0] === "symbolic-ref") return "release-work";
      if (args[0] === "config" && args[2] === "remote.pushDefault") return "mirror";
      if (args[0] === "push") {
        return "To example\n=\trefs/heads/release-work:refs/heads/release-work\t[up to date]\nDone";
      }
      throw new Error("config not set");
    });

    expect(getPushTarget("/repo")).toEqual({ remote: "mirror", branch: "release-work" });
    expect(execFileSyncMock).not.toHaveBeenCalledWith(
      "git",
      ["config", "--get", "branch.release-work.remote"],
      expect.anything(),
    );
  });

  it("preserves a configured HEAD push refspec destination", () => {
    execFileSyncMock.mockImplementation((_command, args) => {
      if (args[0] === "symbolic-ref") return "release-work";
      if (args[0] === "config" && args[2] === "branch.release-work.pushRemote") return "fork";
      if (args[0] === "push") {
        return "To example\n=\tHEAD:refs/heads/releases/next\t[up to date]\nDone";
      }
      throw new Error("unexpected command");
    });

    expect(getPushTarget("/repo")).toEqual({ remote: "fork", branch: "releases/next" });
  });

  it("atomically pushes the configured upstream branch and more than three package tags in one command", () => {
    execFileSyncMock.mockReturnValue("");
    const packageTags = ["pkg-a@1.0.0", "pkg-b@2.0.0", "pkg-c@3.0.0", "pkg-d@4.0.0"];

    pushMonorepoRelease("/repo", packageTags, { remote: "upstream", branch: "releases/next" });

    expect(execFileSyncMock).toHaveBeenLastCalledWith(
      "git",
      [
        "push",
        "--atomic",
        "upstream",
        "HEAD:refs/heads/releases/next",
        "refs/tags/pkg-a@1.0.0:refs/tags/pkg-a@1.0.0",
        "refs/tags/pkg-b@2.0.0:refs/tags/pkg-b@2.0.0",
        "refs/tags/pkg-c@3.0.0:refs/tags/pkg-c@3.0.0",
        "refs/tags/pkg-d@4.0.0:refs/tags/pkg-d@4.0.0",
      ],
      expect.objectContaining({ cwd: "/repo" }),
    );
    expect(execFileSyncMock).toHaveBeenCalledTimes(1);
  });

  it("surfaces an atomic push failure without attempting another push", () => {
    execFileSyncMock.mockImplementationOnce(() => {
      const error = new Error("atomic push failed");
      error.stderr = "error: atomic push failed";
      throw error;
    });

    expect(() =>
      pushMonorepoRelease("/repo", ["pkg-a@1.0.0", "pkg-b@2.0.0"], {
        remote: "upstream",
        branch: "releases/next",
      }),
    ).toThrow("error: atomic push failed");
    expect(execFileSyncMock).toHaveBeenCalledTimes(1);
  });

  it("does nothing when stageFiles gets empty input", () => {
    stageFiles([], "/repo");
    expect(execFileSyncMock).not.toHaveBeenCalled();
  });

  it("pushes current branch and specific release tags when provided", () => {
    execFileSyncMock.mockReturnValue("");

    push("/repo", ["v1.2.3"]);

    expect(execFileSyncMock).toHaveBeenNthCalledWith(1, "git", ["push"], expect.objectContaining({ cwd: "/repo" }));
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      "git",
      ["push", "origin", "v1.2.3"],
      expect.objectContaining({ cwd: "/repo" }),
    );
  });

  it("falls back to pushing all tags when explicit tags are not provided", () => {
    execFileSyncMock.mockReturnValue("");

    push("/repo");

    expect(execFileSyncMock).toHaveBeenNthCalledWith(1, "git", ["push"], expect.objectContaining({ cwd: "/repo" }));
    expect(execFileSyncMock).toHaveBeenNthCalledWith(
      2,
      "git",
      ["push", "--tags"],
      expect.objectContaining({ cwd: "/repo" }),
    );
  });

  it("rethrows git errors with stderr when present", () => {
    execFileSyncMock.mockImplementationOnce(() => {
      const error = new Error("failed");
      error.stderr = "fatal: not a git repository";
      throw error;
    });

    expect(() => getLatestTag("/repo")).toThrow("fatal: not a git repository");
  });

  describe("getRemoteUrl", () => {
    it("returns the origin remote URL", () => {
      execFileSyncMock.mockReturnValueOnce("git@github.com:org/repo.git");
      expect(getRemoteUrl("/repo")).toBe("git@github.com:org/repo.git");
      expect(execFileSyncMock).toHaveBeenCalledWith(
        "git",
        ["remote", "get-url", "origin"],
        expect.objectContaining({ cwd: "/repo" }),
      );
    });

    it("returns a configured non-origin remote URL", () => {
      execFileSyncMock.mockReturnValueOnce("git@github.com:org/repo.git");
      expect(getRemoteUrl("/repo", "upstream")).toBe("git@github.com:org/repo.git");
      expect(execFileSyncMock).toHaveBeenCalledWith(
        "git",
        ["remote", "get-url", "upstream"],
        expect.objectContaining({ cwd: "/repo" }),
      );
    });

    it("returns null when no remote is configured", () => {
      execFileSyncMock.mockImplementationOnce(() => {
        throw new Error("No such remote 'origin'");
      });
      expect(getRemoteUrl("/repo")).toBeNull();
    });
  });

  describe("normalizeRepoUrl", () => {
    it("normalizes SSH URLs for any host", () => {
      expect(normalizeRepoUrl("git@github.com:org/repo.git")).toBe("https://github.com/org/repo");
      expect(normalizeRepoUrl("git@github.com:org/repo")).toBe("https://github.com/org/repo");
      expect(normalizeRepoUrl("git@gitlab.com:org/repo.git")).toBe("https://gitlab.com/org/repo");
      expect(normalizeRepoUrl("git@bitbucket.org:org/repo.git")).toBe("https://bitbucket.org/org/repo");
    });

    it("normalizes HTTPS URLs for any host", () => {
      expect(normalizeRepoUrl("https://github.com/org/repo.git")).toBe("https://github.com/org/repo");
      expect(normalizeRepoUrl("https://github.com/org/repo")).toBe("https://github.com/org/repo");
      expect(normalizeRepoUrl("https://gitlab.com/org/repo.git")).toBe("https://gitlab.com/org/repo");
      expect(normalizeRepoUrl("http://github.com/org/repo.git")).toBe("https://github.com/org/repo");
    });

    it("strips git+ prefix", () => {
      expect(normalizeRepoUrl("git+https://github.com/org/repo.git")).toBe("https://github.com/org/repo");
    });

    it("returns null for empty or null input", () => {
      expect(normalizeRepoUrl(null)).toBeNull();
      expect(normalizeRepoUrl("")).toBeNull();
    });
  });

  describe("getPackageTagVersion", () => {
    it("extracts the version from scoped and unscoped package tags", () => {
      expect(getPackageTagVersion("@org/a-test-repo@0.23.0")).toBe("0.23.0");
      expect(getPackageTagVersion("data-plane-ui@1.0.0-rc.2")).toBe("1.0.0-rc.2");
      expect(getPackageTagVersion(null)).toBeNull();
    });
  });

  describe("compareVersions", () => {
    it("orders by SemVer precedence including pre-releases", () => {
      const sorted = ["1.0.0", "1.0.0-rc.10", "0.9.9", "1.0.0-rc.2", "1.10.0", "1.2.0", "1.0.0-alpha"].toSorted(
        compareVersions,
      );
      expect(sorted).toEqual(["0.9.9", "1.0.0-alpha", "1.0.0-rc.2", "1.0.0-rc.10", "1.0.0", "1.2.0", "1.10.0"]);
    });
  });

  describe("getLatestPackageTag", () => {
    it("finds scoped <package-name>@<version> tags for scoped packages", () => {
      execFileSyncMock.mockImplementation((_, args) =>
        args[2] === "@org/a-test-repo@*" ? "@org/a-test-repo@0.22.1\n@org/a-test-repo@0.23.0\n" : "",
      );

      expect(getLatestPackageTag("@org/a-test-repo", "/repo")).toBe("@org/a-test-repo@0.23.0");
      expect(execFileSyncMock).toHaveBeenCalledWith(
        "git",
        ["tag", "--list", "@org/a-test-repo@*", "--merged", "HEAD"],
        expect.objectContaining({ cwd: "/repo" }),
      );
      expect(execFileSyncMock).toHaveBeenCalledTimes(1);
    });

    it("ignores scope-less tags for scoped packages", () => {
      execFileSyncMock.mockImplementation((_, args) =>
        args[2] === "@scope/pkg@*" ? "@scope/pkg@1.0.0\n" : "pkg@2.0.0\n",
      );
      expect(getLatestPackageTag("@scope/pkg", "/repo")).toBe("@scope/pkg@1.0.0");
      expect(execFileSyncMock).toHaveBeenCalledTimes(1);
    });

    it("orders scoped tags by SemVer precedence", () => {
      execFileSyncMock.mockReturnValueOnce("@scope/pkg@1.9.0\n@scope/pkg@1.10.0\n@scope/pkg@1.2.0\n");
      expect(getLatestPackageTag("@scope/pkg", "/repo")).toBe("@scope/pkg@1.10.0");
    });

    it("ranks a release above its release candidates and ignores non-version suffixes", () => {
      execFileSyncMock.mockReturnValueOnce("pkg@1.0.0-rc.3\npkg@1.0.0\npkg@next\npkg@0.9.0\n");
      expect(getLatestPackageTag("pkg", "/repo")).toBe("pkg@1.0.0");
    });

    it("returns the latest tag for an unscoped package", () => {
      execFileSyncMock.mockReturnValueOnce("semver-release@0.3.0\nsemver-release@0.2.0\n");
      expect(getLatestPackageTag("semver-release", "/repo")).toBe("semver-release@0.3.0");
      expect(execFileSyncMock).toHaveBeenCalledTimes(1);
    });

    it("returns null when no tags match the package", () => {
      execFileSyncMock.mockReturnValue("");
      expect(getLatestPackageTag("@nilzona/semver-release", "/repo")).toBeNull();
    });

    it("handles package names with no prior tags", () => {
      execFileSyncMock.mockReturnValueOnce("\n");
      expect(getLatestPackageTag("new-pkg", "/repo")).toBeNull();
    });
  });

  describe("listPackageTags", () => {
    it("returns matching pre-release tags for a package", () => {
      execFileSyncMock.mockReturnValueOnce("frontend-tools@1.1.0-rc.1\nfrontend-tools@1.1.0-rc.2\n");
      const tags = listPackageTags("frontend-tools", "1.1.0-rc*", "/repo");
      expect(tags).toEqual(["frontend-tools@1.1.0-rc.1", "frontend-tools@1.1.0-rc.2"]);
      expect(execFileSyncMock).toHaveBeenCalledWith(
        "git",
        ["tag", "--list", "frontend-tools@1.1.0-rc*"],
        expect.objectContaining({ cwd: "/repo" }),
      );
    });

    it("lists pre-release tags by full scoped package name", () => {
      execFileSyncMock.mockReturnValueOnce("@org/pkg-a@1.1.0-rc.2\n");
      expect(listPackageTags("@org/pkg-a", "1.1.0-rc*", "/repo")).toEqual(["@org/pkg-a@1.1.0-rc.2"]);
      expect(execFileSyncMock).toHaveBeenCalledWith(
        "git",
        ["tag", "--list", "@org/pkg-a@1.1.0-rc*"],
        expect.objectContaining({ cwd: "/repo" }),
      );
    });

    it("returns empty array when no tags match", () => {
      execFileSyncMock.mockReturnValueOnce("");
      expect(listPackageTags("frontend-tools", "2.0.0-rc*", "/repo")).toEqual([]);
    });
  });
});
