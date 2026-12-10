import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { release } from "../../index.js";
import { getCommitsSince, getLatestPackageTag } from "../git.js";

/** Default `maxBuffer` of child_process.execFileSync (1 MiB). */
const DEFAULT_MAX_BUFFER = 1024 * 1024;

const tempDirs = [];

/**
 * Creates a temporary git repository with a local bare remote and upstream tracking.
 * @param {Record<string, string>} files - Initial files (relative path → contents).
 * @returns {{ dir: string, git: (...args: string[]) => string }}
 */
function createRepo(files) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-int-"));
  tempDirs.push(root);
  const dir = path.join(root, "work");
  const remote = path.join(root, "remote.git");
  fs.mkdirSync(dir);

  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      maxBuffer: 64 * DEFAULT_MAX_BUFFER,
    });

  execFileSync("git", ["init", "--bare", "--quiet", remote]);
  git("init", "--quiet", "--initial-branch=main");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test User");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgSign", "false");

  for (const [file, contents] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), contents);
  }
  git("add", ".");
  git("commit", "--quiet", "-m", "chore: initial");
  git("remote", "add", "origin", remote);
  git("push", "--quiet", "-u", "origin", "main");

  return { dir, git };
}

/**
 * Adds commits whose combined `git log` output exceeds execFileSync's default buffer.
 * @param {string} dir
 * @param {(...args: string[]) => string} git
 * @param {string} subject - Commit subject used for every commit.
 * @returns {void}
 */
function addLargeHistory(dir, git, subject) {
  const bodyFile = path.join(dir, "..", "body.txt");
  const body = `${"x".repeat(99)}\n`.repeat(4000); // ~400 KB per commit
  for (let i = 0; i < 4; i++) {
    fs.writeFileSync(bodyFile, `${subject} ${i}\n\n${body}`);
    git("commit", "--quiet", "--allow-empty", "-F", bodyFile);
  }
}

/**
 * Snapshot of everything a dry run must not change.
 * @param {string} dir
 * @param {(...args: string[]) => string} git
 * @returns {{ head: string, tags: string, status: string, remote: string }}
 */
function repoState(dir, git) {
  return {
    head: git("rev-parse", "HEAD"),
    tags: git("tag", "--list"),
    status: git("status", "--porcelain"),
    remote: git("ls-remote", "origin"),
  };
}

const pkgJson = (name, version) => JSON.stringify({ name, version }, null, 2);

afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("release integration (real git)", () => {
  it("finds <package-name>@<version> tags and ignores scope-less tags in a real repository", () => {
    const { dir, git } = createRepo({ "README.md": "x" });
    git("tag", "@org/pkg-b@0.22.0");
    git("tag", "@org/pkg-b@0.23.0");
    git("tag", "data-plane-ui-extra@9.0.0");
    git("tag", "legacy-pkg@1.2.0");
    git("tag", "legacy-pkg@1.10.0");

    expect(getLatestPackageTag("@org/pkg-b", dir)).toBe("@org/pkg-b@0.23.0");
    expect(getLatestPackageTag("@org/legacy-pkg", dir)).toBeNull();
    expect(getLatestPackageTag("legacy-pkg", dir)).toBe("legacy-pkg@1.10.0");
    expect(getLatestPackageTag("@org/missing-pkg", dir)).toBeNull();
  });

  it("reads untagged history larger than execFileSync's default buffer", async () => {
    const { dir, git } = createRepo({ "README.md": "x" });
    addLargeHistory(dir, git, "feat: big change");

    const logSize = Buffer.byteLength(git("log", "--no-merges", "--format=%H%x1f%s%x1f%b%x1e"));
    expect(logSize).toBeGreaterThan(DEFAULT_MAX_BUFFER);

    const commits = await getCommitsSince(null, dir);
    expect(commits).toHaveLength(5);
    expect(commits[0].subject).toBe("feat: big change 3");
    expect(commits[0].body.length).toBeGreaterThan(390_000);
  });

  it("dry-runs a monorepo with scoped tags and large history without mutating anything", async () => {
    const { dir, git } = createRepo({
      "package.json": pkgJson("root", "0.0.0"),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/data-plane-ui/package.json": pkgJson("@org/pkg-b", "0.23.0"),
      "packages/legacy-ui/package.json": pkgJson("@org/legacy-ui", "1.4.0"),
    });
    // Large history before the tags; previously scanned in full because the scoped tag was missed.
    addLargeHistory(dir, git, "chore: noise");
    git("tag", "@org/pkg-b@0.23.0");
    git("tag", "@org/legacy-ui@1.4.0");
    git("commit", "--quiet", "--allow-empty", "-m", "feat(data-plane-ui): new widget");
    git("commit", "--quiet", "--allow-empty", "-m", "fix(legacy-ui): bug");

    const before = repoState(dir, git);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await release({ cwd: dir, ci: true, dryRun: true, monorepo: true });

    const output = info.mock.calls.flat().join("\n");
    expect(output).toContain("  - @org/pkg-b@0.24.0");
    expect(output).toContain("  - @org/legacy-ui@1.4.1");
    expect(repoState(dir, git)).toEqual(before);
  });

  it("tags releases with the full package name and ignores scope-less tags", async () => {
    const { dir, git } = createRepo({
      "package.json": pkgJson("root", "0.0.0"),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/fresh-scoped/package.json": pkgJson("@org/fresh-scoped", "0.1.0"),
      "packages/fresh-plain/package.json": pkgJson("fresh-plain", "0.1.0"),
      "packages/legacy/package.json": pkgJson("@org/legacy", "2.0.0"),
    });
    git("tag", "legacy@2.0.0");
    git("commit", "--quiet", "--allow-empty", "-m", "fix(fresh-scoped,fresh-plain,legacy): x");

    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});

    await release({ cwd: dir, ci: true, dryRun: true, monorepo: true });

    const output = info.mock.calls.flat().join("\n");
    expect(output).toContain("  - @org/fresh-scoped@0.1.1");
    expect(output).toContain("  - fresh-plain@0.1.1");
    expect(output).toContain("  - @org/legacy@2.0.1");
    expect(output).not.toMatch(/^  - legacy@/m);
  });

  it("dry-runs a single package with no v* tag and large history", async () => {
    const { dir, git } = createRepo({ "package.json": pkgJson("single", "1.0.0") });
    addLargeHistory(dir, git, "feat: big change");

    const before = repoState(dir, git);
    const info = vi.spyOn(console, "info").mockImplementation(() => {});

    await release({ cwd: dir, ci: true, dryRun: true });

    expect(info).toHaveBeenCalledWith("🧪 [dry-run] tag name: v1.1.0");
    expect(repoState(dir, git)).toEqual(before);
  });

  describe("with a maintenance branch", () => {
    /**
     * `main` and `release/1.0.x` share the first release; the branch has tagged a patch of its own.
     * @param {Record<string, string>} files
     * @param {string} firstTag - Tag on the shared commit.
     * @param {string} branchTag - Tag on the maintenance branch.
     * @returns {{ dir: string, git: (...args: string[]) => string }}
     */
    function createRepoWithMaintenanceBranch(files, firstTag, branchTag) {
      const repo = createRepo(files);
      repo.git("tag", firstTag);
      repo.git("checkout", "--quiet", "-b", "release/1.0.x");
      repo.git("commit", "--quiet", "--allow-empty", "-m", "fix: hotfix");
      repo.git("tag", branchTag);
      repo.git("push", "--quiet", "-u", "origin", "release/1.0.x");
      repo.git("checkout", "--quiet", "main");
      return repo;
    }

    it("skips a version the maintenance branch has already tagged when releasing from main", async () => {
      const { dir, git } = createRepoWithMaintenanceBranch(
        { "package.json": pkgJson("single", "1.0.0") },
        "v1.0.0",
        "v1.0.1",
      );
      git("commit", "--quiet", "--allow-empty", "-m", "fix: on main");
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      await release({ cwd: dir, ci: true, dryRun: true });

      expect(info).toHaveBeenCalledWith("🧪 [dry-run] tag name: v1.0.2");
      expect(warn.mock.calls.flat().join("\n")).toContain("v1.0.1 already exists");
    });

    it("continues from the branch's own latest tag when releasing from the maintenance branch", async () => {
      const { dir, git } = createRepoWithMaintenanceBranch(
        { "package.json": pkgJson("single", "1.0.0") },
        "v1.0.0",
        "v1.0.1",
      );
      git("commit", "--quiet", "--allow-empty", "-m", "feat: on main");
      git("tag", "v2.0.0");
      git("checkout", "--quiet", "release/1.0.x");
      git("commit", "--quiet", "--allow-empty", "-m", "fix: another hotfix");
      const info = vi.spyOn(console, "info").mockImplementation(() => {});

      await release({ cwd: dir, ci: true, dryRun: true });

      const output = info.mock.calls.flat().join("\n");
      expect(output).toContain("🧪 [dry-run] tag name: v1.0.2");
      // The changelog only covers the branch's own commits since v1.0.1.
      expect(output).toContain("another hotfix");
      expect(output).not.toContain("on main");
    });

    it("rejects an explicit version that is already tagged before writing or committing anything", async () => {
      const { dir, git } = createRepoWithMaintenanceBranch(
        { "package.json": pkgJson("single", "1.0.0") },
        "v1.0.0",
        "v1.0.1",
      );
      git("commit", "--quiet", "--allow-empty", "-m", "fix: on main");
      const before = repoState(dir, git);
      vi.spyOn(console, "info").mockImplementation(() => {});

      await expect(release({ cwd: dir, ci: true, version: "1.0.1" })).rejects.toThrow("Tag v1.0.1 already exists");
      expect(repoState(dir, git)).toEqual(before);
    });

    it("skips a package version the maintenance branch has already tagged in a monorepo", async () => {
      const { dir, git } = createRepoWithMaintenanceBranch(
        {
          "package.json": pkgJson("root", "0.0.0"),
          "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
          "packages/pkg/package.json": pkgJson("@scope/pkg", "1.0.0"),
        },
        "@scope/pkg@1.0.0",
        "@scope/pkg@1.0.1",
      );
      git("commit", "--quiet", "--allow-empty", "-m", "fix(pkg): on main");
      const info = vi.spyOn(console, "info").mockImplementation(() => {});
      vi.spyOn(console, "warn").mockImplementation(() => {});

      await release({ cwd: dir, ci: true, dryRun: true, monorepo: true });

      expect(info.mock.calls.flat().join("\n")).toContain("  - @scope/pkg@1.0.2");
    });
  });
});
