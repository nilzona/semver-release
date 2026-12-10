import { execFileSync, spawn } from "node:child_process";

/**
 * Output cap for bounded git commands (tag listings, config, etc.). Node's default
 * of 1 MiB is too small for repositories with many tags. Unbounded output such as
 * `git log` is streamed instead (see {@link getCommitsSince}).
 */
const GIT_MAX_BUFFER = 64 * 1024 * 1024;

/** Max stderr kept from streamed git commands for error messages. */
const STDERR_LIMIT = 64 * 1024;

const PACKAGE_TAG_VERSION_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/;

/**
 * Runs a git command and returns stdout as trimmed utf8 text.
 * @param {string[]} args - Git command arguments.
 * @param {string} [cwd=process.cwd()] - Working directory for git command.
 * @returns {string}
 */
function runGit(args, cwd = process.cwd()) {
  try {
    return execFileSync("git", args, {
      cwd,
      stdio: ["ignore", "pipe", "pipe"],
      encoding: "utf8",
      maxBuffer: GIT_MAX_BUFFER,
    }).trim();
  } catch (error) {
    const stderr = error?.stderr ? String(error.stderr).trim() : "";
    const message = stderr || error?.message || "Git command failed";
    throw new Error(message, { cause: error });
  }
}

/**
 * Reads an optional git config value.
 * @param {string} key - Git config key.
 * @param {string} [cwd] - Git repository directory.
 * @returns {string | null}
 */
function getOptionalConfig(key, cwd) {
  try {
    return runGit(["config", "--get", key], cwd) || null;
  } catch {
    return null;
  }
}

/** `git tag` arguments that limit the listing to tags reachable from HEAD. */
const REACHABLE_FROM_HEAD = ["--merged", "HEAD"];

/**
 * Gets the latest version tag matching v* sorted by semantic version order, among the tags
 * reachable from HEAD. Tags that only exist on other branches are ignored, so a release from a
 * maintenance branch (e.g. `release/8.770.x`) continues from that branch's own latest tag
 * instead of the highest tag in the repository.
 * @param {string} [cwd] - Git repository directory.
 * @returns {string | null}
 */
export function getLatestTag(cwd) {
  const output = runGit(["tag", "--list", "v*", ...REACHABLE_FROM_HEAD, "--sort=-v:refname"], cwd);
  if (!output) {
    return null;
  }

  return output.split("\n")[0].trim() || null;
}

/**
 * Parses one `git log` record produced by {@link getCommitsSince}.
 * @param {string} record
 * @returns {{hash: string, subject: string, body: string} | null}
 */
function parseCommitRecord(record) {
  const entry = record.trim();
  if (!entry) return null;
  const [hash = "", subject = "", body = ""] = entry.split("\x1f");
  return { hash: hash.trim(), subject: subject.trim(), body: body.trim() };
}

/**
 * Reads commits from git log since a given tag.
 * Merge commits are excluded (`--no-merges`): they carry no conventional-commit
 * meaning and only add noise to the changelog.
 * Output is streamed and parsed incrementally, so histories of any size (e.g. a
 * package without a previous tag) do not hit a child-process output buffer limit.
 * @param {string | null} tag - Starting tag for release range. If null, uses all history.
 * @param {string} [cwd=process.cwd()] - Git repository directory.
 * @returns {Promise<Array<{hash: string, subject: string, body: string}>>}
 */
export function getCommitsSince(tag, cwd = process.cwd()) {
  const format = "%H%x1f%s%x1f%b%x1e";
  const args = ["log", "--no-merges", `--format=${format}`];

  if (tag) {
    args.push(`${tag}..HEAD`);
  }

  return new Promise((resolve, reject) => {
    /** @type {Array<{hash: string, subject: string, body: string}>} */
    const commits = [];
    let pending = "";
    let stderr = "";
    let settled = false;

    const fail = (error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };

    const child = spawn("git", args, { cwd, stdio: ["ignore", "pipe", "pipe"] });

    child.stdout.setEncoding("utf8");
    child.stdout.on("data", (chunk) => {
      const records = (pending + chunk).split("\x1e");
      pending = records.pop() ?? "";
      for (const record of records) {
        const parsed = parseCommitRecord(record);
        if (parsed) commits.push(parsed);
      }
    });

    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr = (stderr + chunk).slice(-STDERR_LIMIT);
    });

    child.on("error", (error) => {
      fail(new Error(`Failed to run git ${args.join(" ")}: ${error.message}`, { cause: error }));
    });

    child.on("close", (code, signal) => {
      if (code !== 0) {
        const reason = stderr.trim() || (signal ? `terminated by ${signal}` : `exited with code ${code}`);
        fail(new Error(`git log failed: ${reason}`));
        return;
      }
      const last = parseCommitRecord(pending);
      if (last) commits.push(last);
      if (!settled) {
        settled = true;
        resolve(commits);
      }
    });
  });
}

/**
 * Gets the current HEAD commit SHA.
 * @param {string} [cwd] - Git repository directory.
 * @returns {string}
 */
export function getHeadCommit(cwd) {
  return runGit(["rev-parse", "HEAD"], cwd);
}

/**
 * Stages a list of files with git add.
 * @param {string[]} files - File paths relative to repository root.
 * @param {string} [cwd] - Git repository directory.
 * @returns {void}
 */
export function stageFiles(files, cwd) {
  if (!Array.isArray(files) || files.length === 0) {
    return;
  }

  runGit(["add", ...files], cwd);
}

/**
 * Creates a commit with the provided message.
 * @param {string} message - Commit message.
 * @param {string} [cwd] - Git repository directory.
 * @returns {void}
 */
export function commit(message, cwd) {
  runGit(["commit", "-m", message], cwd);
}

/**
 * Creates a git tag.
 * @param {string} tagName - Tag name to create.
 * @param {string} [cwd] - Git repository directory.
 * @returns {void}
 */
export function createTag(tagName, cwd) {
  runGit(["tag", tagName], cwd);
}

/**
 * Resolves the remote and destination branch selected by a no-argument `git push`.
 * Push remote precedence is branch.pushRemote, remote.pushDefault, branch.remote,
 * then origin. Git itself resolves the destination according to push.default and
 * any configured push refspecs through a non-mutating porcelain dry run.
 * @param {string} [cwd] - Git repository directory.
 * @returns {{remote: string, branch: string}}
 */
export function getPushTarget(cwd) {
  const localBranch = runGit(["symbolic-ref", "--quiet", "--short", "HEAD"], cwd);
  const remote =
    getOptionalConfig(`branch.${localBranch}.pushRemote`, cwd) ||
    getOptionalConfig("remote.pushDefault", cwd) ||
    getOptionalConfig(`branch.${localBranch}.remote`, cwd) ||
    "origin";
  const output = runGit(["push", "--dry-run", "--porcelain", "--no-verify", remote], cwd);
  const sourceRef = `refs/heads/${localBranch}`;
  const destinations = output
    .split("\n")
    .map((line) => line.split("\t")[1])
    .filter(Boolean)
    .map((refspec) => refspec.split(":"))
    .filter(
      ([source, destination]) => (source === sourceRef || source === "HEAD") && destination?.startsWith("refs/heads/"),
    )
    .map(([, destination]) => destination.slice("refs/heads/".length));

  if (destinations.length !== 1) {
    throw new Error(`Unable to resolve push destination for branch ${localBranch}`);
  }

  return {
    remote,
    branch: destinations[0],
  };
}

/**
 * Pushes a monorepo release branch update and all package tags atomically.
 * @param {string} cwd - Git repository directory.
 * @param {string[]} packageTags - Package tags created for the release.
 * @param {{remote: string, branch: string}} [target] - Pre-resolved push target.
 * @returns {void}
 */
export function pushMonorepoRelease(cwd, packageTags, target = getPushTarget(cwd)) {
  runGit(
    [
      "push",
      "--atomic",
      target.remote,
      `HEAD:refs/heads/${target.branch}`,
      ...packageTags.map((tag) => `refs/tags/${tag}:refs/tags/${tag}`),
    ],
    cwd,
  );
}

/**
 * Pushes commits and tags to the remote repository.
 * @param {string} [cwd]
 * @param {string[]} [tags] - Optional list of tags to push. When omitted, all tags are pushed.
 * @returns {void}
 */
export function push(cwd, tags) {
  // Push current branch
  runGit(["push"], cwd);

  // Push only tags created in this release when available to avoid unrelated tag conflicts.
  if (Array.isArray(tags) && tags.length > 0) {
    runGit(["push", "origin", ...tags], cwd);
    return;
  }

  // Backwards-compatible fallback: push all tags.
  runGit(["push", "--tags"], cwd);
}

/**
 * Returns the URL of a remote, or null if not set or on error.
 * @param {string} [cwd] - Git repository directory.
 * @param {string} [remote="origin"] - Remote name.
 * @returns {string | null}
 */
export function getRemoteUrl(cwd, remote = "origin") {
  try {
    return runGit(["remote", "get-url", remote], cwd);
  } catch {
    return null;
  }
}

/**
 * Normalizes a repository URL to a plain HTTPS URL without a trailing `.git`.
 * Handles SSH (`git@host:org/repo.git`), HTTPS, HTTP, and `git+https` formats.
 * Returns null for empty or unrecognizable input.
 * @param {string | null} rawUrl - Raw remote URL (SSH or HTTPS format).
 * @returns {string | null}
 */
export function normalizeRepoUrl(rawUrl) {
  if (!rawUrl) return null;
  let url = rawUrl.trim();

  // Strip git+ prefix
  url = url.replace(/^git\+/, "");

  // Strip trailing .git
  url = url.replace(/\.git$/, "");

  // Handle SSH: git@host.com:org/repo
  const sshMatch = /^git@([^:]+):(.+)$/.exec(url);
  if (sshMatch) return `https://${sshMatch[1]}/${sshMatch[2]}`;

  // Handle HTTPS/HTTP: normalize to https
  if (/^https?:\/\//.test(url)) return url.replace(/^http:\/\//, "https://");

  return null;
}

/**
 * Compares two semantic versions (with optional pre-release) by SemVer precedence.
 * @param {string} a
 * @param {string} b
 * @returns {number} Negative if a < b, positive if a > b, 0 if equal.
 */
export function compareVersions(a, b) {
  const pa = PACKAGE_TAG_VERSION_RE.exec(a);
  const pb = PACKAGE_TAG_VERSION_RE.exec(b);
  if (!pa || !pb) {
    throw new Error(`Invalid semantic version: ${pa ? b : a}`);
  }

  for (let i = 1; i <= 3; i++) {
    const diff = Number(pa[i]) - Number(pb[i]);
    if (diff !== 0) return diff;
  }

  const preA = pa[4];
  const preB = pb[4];
  // A release outranks its pre-releases.
  if (!preA && !preB) return 0;
  if (!preA) return 1;
  if (!preB) return -1;

  const idsA = preA.split(".");
  const idsB = preB.split(".");
  for (let i = 0; i < Math.max(idsA.length, idsB.length); i++) {
    const x = idsA[i];
    const y = idsB[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    const xNum = /^\d+$/.test(x);
    const yNum = /^\d+$/.test(y);
    if (xNum && yNum) {
      const diff = Number(x) - Number(y);
      if (diff !== 0) return diff;
    } else if (xNum !== yNum) {
      return xNum ? -1 : 1;
    } else if (x !== y) {
      return x < y ? -1 : 1;
    }
  }
  return 0;
}

/**
 * Extracts the version from a package tag (`<name>@<version>`, where name may be scoped).
 * @param {string | null} tag
 * @returns {string | null}
 */
export function getPackageTagVersion(tag) {
  if (!tag) return null;
  return tag.slice(tag.lastIndexOf("@") + 1);
}

/**
 * Gets the latest `<package-name>@<version>` tag for a monorepo package, using the
 * full npm name (e.g. `@nilzona/semver-release@1.2.3`). The tag with the highest
 * SemVer precedence wins.
 * @param {string} packageName - Full npm package name (e.g. "@nilzona/semver-release").
 * @param {string} [cwd] - Git repository directory.
 * @returns {string | null}
 */
export function getLatestPackageTag(packageName, cwd) {
  /** @type {{tag: string, version: string} | null} */
  let latest = null;
  for (const tag of listTags(`${packageName}@*`, cwd, { reachable: true })) {
    const version = tag.slice(packageName.length + 1);
    if (!PACKAGE_TAG_VERSION_RE.test(version)) continue;
    if (!latest || compareVersions(version, latest.version) > 0) {
      latest = { tag, version };
    }
  }
  return latest?.tag ?? null;
}

/**
 * Lists `<package-name>@<pattern>` tags for a monorepo package.
 * @param {string} packageName - Full npm package name (e.g. "@nilzona/semver-release").
 * @param {string} pattern - Version glob suffix (e.g. "1.0.0-rc*").
 * @param {string} [cwd] - Git repository directory.
 * @returns {string[]}
 */
export function listPackageTags(packageName, pattern, cwd) {
  return listTags(`${packageName}@${pattern}`, cwd);
}

/**
 * Lists git tags matching a glob pattern.
 * @param {string} pattern - Glob pattern for git tag listing (e.g. "v1.2.3-rc*").
 * @param {string} [cwd] - Git repository directory.
 * @param {{ reachable?: boolean }} [options] - `reachable` limits the result to tags reachable from HEAD.
 * @returns {string[]} Array of tag names (may be empty).
 */
export function listTags(pattern, cwd, { reachable = false } = {}) {
  const output = runGit(["tag", "--list", pattern, ...(reachable ? REACHABLE_FROM_HEAD : [])], cwd);
  if (!output) return [];
  return output
    .split("\n")
    .map((s) => s.trim())
    .filter(Boolean);
}

/**
 * Returns true if the given directory is inside a git repository.
 * @param {string} [cwd]
 * @returns {boolean}
 */
export function isGitRepository(cwd) {
  try {
    const out = runGit(["rev-parse", "--is-inside-work-tree"], cwd);
    return out.trim() === "true";
  } catch {
    return false;
  }
}

/**
 * Returns true when the working tree has no modified, staged or untracked files.
 * @param {string} [cwd]
 * @returns {boolean}
 */
export function isWorkingTreeClean(cwd) {
  try {
    // --porcelain gives machine-readable output; any output means there are changes
    const out = runGit(["status", "--porcelain"], cwd);
    return out.trim() === "";
  } catch {
    // If git fails, treat as not clean
    return false;
  }
}

/**
 * Returns true when the current branch has an upstream tracking branch set.
 * @param {string} [cwd]
 * @returns {boolean}
 */
export function isBranchTracked(cwd) {
  try {
    // Resolve the upstream for the current branch; this fails if no upstream is set
    runGit(["rev-parse", "--abbrev-ref", "--symbolic-full-name", "@{u}"], cwd);
    return true;
  } catch {
    return false;
  }
}
