import fs from "node:fs";
import path from "node:path";

/**
 * Parses pnpm-workspace.yaml for the `packages` key containing a string array.
 * This is a minimal line-based parser that handles only the subset needed for
 * pnpm-workspace.yaml — no full YAML library is required.
 * @param {string} content - Raw YAML file content.
 * @returns {string[] | null} Array of package globs, or null if not found.
 */
function parsePnpmWorkspaceYaml(content) {
  const lines = content.split("\n");
  let inPackages = false;
  const patterns = [];

  for (const line of lines) {
    if (/^packages\s*:/.test(line)) {
      inPackages = true;
    } else if (inPackages) {
      // Stop when a new top-level key is encountered
      if (/^\S/.test(line) && line.trim() !== "") {
        break;
      }
      // Match list items: `  - "value"`, `  - 'value'`, or `  - value`
      const match = /^\s+-\s+["']?([^"'\n]+?)["']?\s*$/.exec(line);
      if (match) {
        patterns.push(match[1].trim());
      }
    }
  }

  return patterns.length > 0 ? patterns : null;
}

/**
 * Expands a glob pattern with `*` (single directory) or `**` (recursive) wildcards
 * to matching directories. Literal segments are resolved as-is.
 * @param {string} pattern - Glob pattern relative to `cwd` (e.g. "packages/*").
 * @param {string} cwd - Root directory for resolution.
 * @returns {string[]} Absolute paths of matched directories.
 */
function expandGlobToDirectories(pattern, cwd) {
  const parts = pattern.split("/");

  /**
   * @param {string[]} dirParts - Resolved path segments so far.
   * @param {string[]} remainingParts - Pattern segments yet to be matched.
   * @returns {string[]}
   */
  function expand(dirParts, remainingParts) {
    if (remainingParts.length === 0) {
      const absPath = path.join(cwd, ...dirParts);
      try {
        if (fs.statSync(absPath).isDirectory()) {
          return [absPath];
        }
      } catch {
        // not accessible or not a directory
      }
      return [];
    }

    const [head, ...tail] = remainingParts;

    if (head === "**") {
      const results = [];
      // Match zero directory levels: skip ** and continue with tail
      results.push(...expand(dirParts, tail));
      // Match one level: descend into each child directory and recurse with ** still in pattern
      const currentDir = path.join(cwd, ...dirParts);
      try {
        for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            results.push(...expand([...dirParts, entry.name], remainingParts));
          }
        }
      } catch {
        // ignore unreadable directories
      }
      return results;
    }

    if (head === "*") {
      const currentDir = path.join(cwd, ...dirParts);
      const results = [];
      try {
        for (const entry of fs.readdirSync(currentDir, { withFileTypes: true })) {
          if (entry.isDirectory()) {
            results.push(...expand([...dirParts, entry.name], tail));
          }
        }
      } catch {
        // ignore unreadable directories
      }
      return results;
    }

    // Literal path segment
    return expand([...dirParts, head], tail);
  }

  return expand([], parts);
}

/**
 * Detects workspace patterns from the repo root.
 * Checks pnpm-workspace.yaml first, then the package.json `workspaces` field.
 * @param {string} cwd - Repository root.
 * @returns {string[]}
 */
export function detectWorkspacePatterns(cwd) {
  const pnpmWorkspacePath = path.join(cwd, "pnpm-workspace.yaml");
  if (fs.existsSync(pnpmWorkspacePath)) {
    const content = fs.readFileSync(pnpmWorkspacePath, "utf8");
    const patterns = parsePnpmWorkspaceYaml(content);
    if (patterns && patterns.length > 0) {
      return patterns;
    }
  }

  const pkgPath = path.join(cwd, "package.json");
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
      if (Array.isArray(pkg.workspaces) && pkg.workspaces.length > 0) {
        return pkg.workspaces;
      }
    } catch {
      // invalid JSON, fall through
    }
  }

  return [];
}

/**
 * Dependency fields whose internal (workspace) entries require a dependent to be
 * re-released when the dependency bumps. `devDependencies` is intentionally
 * excluded — dev-only changes don't affect published consumers.
 */
const TRIGGER_FIELDS = ["dependencies", "peerDependencies", "optionalDependencies"];

/**
 * Resolves workspace glob patterns to concrete package directories.
 * Packages with `"private": true` in their `package.json` are excluded.
 * @param {string} cwd - Repository root.
 * @param {string[]} patterns - Glob patterns (e.g. ["packages/*"]).
 * @returns {Array<{ name: string, dir: string, version: string, private: boolean, internalDependencies: string[] }>}
 */
export function getWorkspacePackages(cwd, patterns) {
  /** @type {string[]} */
  const dirs = [];

  for (const pattern of patterns) {
    for (const dir of expandGlobToDirectories(pattern, cwd)) {
      if (!dirs.includes(dir)) {
        dirs.push(dir);
      }
    }
  }

  /** @type {Array<{ pkg: any, dir: string }>} */
  const raw = [];

  for (const dir of dirs) {
    const pkgPath = path.join(dir, "package.json");
    if (fs.existsSync(pkgPath)) {
      try {
        const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
        if (pkg.name) {
          raw.push({ pkg, dir });
        }
      } catch {
        // skip packages with unparseable package.json
      }
    }
  }

  // Names of every package in the workspace, used to tell internal deps apart.
  const workspaceNames = new Set(raw.map(({ pkg }) => pkg.name));

  const packages = raw.map(({ pkg, dir }) => {
    /** @type {string[]} */
    const internalDependencies = [];
    for (const field of TRIGGER_FIELDS) {
      const deps = pkg[field];
      if (!deps) continue;
      for (const name of Object.keys(deps)) {
        if (workspaceNames.has(name) && !internalDependencies.includes(name)) {
          internalDependencies.push(name);
        }
      }
    }

    return {
      name: pkg.name,
      dir,
      version: pkg.version || "0.0.0",
      private: Boolean(pkg.private),
      internalDependencies,
    };
  });

  return packages.filter((pkg) => !pkg.private);
}
