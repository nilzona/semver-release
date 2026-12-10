import fs from "node:fs";
import path from "node:path";

/**
 * Parses a semantic version string into numeric parts.
 * @param {string} version - Version string in x.y.z format.
 * @returns {{major: number, minor: number, patch: number}}
 */
function parseVersionString(version) {
  const match = /^(\d+)\.(\d+)\.(\d+)/.exec(version || "");
  if (!match) {
    throw new Error(`Invalid semantic version: ${version}`);
  }

  return {
    major: Number(match[1]),
    minor: Number(match[2]),
    patch: Number(match[3]),
  };
}

/**
 * Reads package version from package.json.
 * @param {string} [cwd=process.cwd()] - Project directory containing package.json.
 * @returns {string}
 */
export function readPackageVersion(cwd = process.cwd()) {
  const packageJsonPath = path.join(cwd, "package.json");
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));

  if (!packageJson.version) {
    throw new Error("Missing version in package.json");
  }

  return packageJson.version;
}

/**
 * Writes a new version to package.json.
 * @param {string} version - Version string to write.
 * @param {string} [cwd=process.cwd()] - Project directory containing package.json.
 * @returns {void}
 */
export function writePackageVersion(version, cwd = process.cwd()) {
  const packageJsonPath = path.join(cwd, "package.json");
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  packageJson.version = version;
  fs.writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
}

/**
 * Rewrites a single dependency spec to point at a newly released version.
 * Symbolic workspace ranges (workspace:*, workspace:^, workspace:~) are kept
 * as-is so pnpm resolves them at publish time. Pinned workspace ranges and plain
 * semver ranges are updated in place, preserving any leading range operator.
 * @param {string} spec - Current dependency spec (e.g. "workspace:^", "^1.2.0").
 * @param {string} newVersion - New version to point at.
 * @returns {string} Updated spec (unchanged if it can't be safely rewritten).
 */
function updateDependencySpec(spec, newVersion) {
  if (spec.startsWith("workspace:")) {
    const range = spec.slice("workspace:".length);
    // Symbolic forms auto-resolve at publish time — leave them untouched.
    if (range === "*" || range === "^" || range === "~") {
      return spec;
    }
    const match = /^([\^~]?)\d+\.\d+\.\d+/.exec(range);
    return match ? `workspace:${match[1]}${newVersion}` : spec;
  }

  // Plain semver range with an optional ^ or ~ operator.
  const match = /^([\^~]?)\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.exec(spec);
  return match ? `${match[1]}${newVersion}` : spec;
}

/**
 * Updates internal (workspace) dependency ranges in a package's package.json so
 * they point at the versions being released. Applies to dependencies,
 * devDependencies, peerDependencies, and optionalDependencies. The file is only
 * rewritten when at least one range actually changes.
 * @param {Record<string, string>} releasedVersions - Map of package name → new version.
 * @param {string} [cwd=process.cwd()] - Package directory containing package.json.
 * @returns {boolean} True if any dependency range was updated.
 */
export function updateInternalDependencies(releasedVersions, cwd = process.cwd()) {
  const packageJsonPath = path.join(cwd, "package.json");
  const packageJson = JSON.parse(fs.readFileSync(packageJsonPath, "utf8"));
  const fields = ["dependencies", "devDependencies", "peerDependencies", "optionalDependencies"];
  let changed = false;

  for (const field of fields) {
    const deps = packageJson[field];
    if (!deps) continue;
    for (const [name, spec] of Object.entries(deps)) {
      const newVersion = releasedVersions[name];
      if (!newVersion || typeof spec !== "string") continue;
      const updated = updateDependencySpec(spec, newVersion);
      if (updated !== spec) {
        deps[name] = updated;
        changed = true;
      }
    }
  }

  if (changed) {
    fs.writeFileSync(packageJsonPath, `${JSON.stringify(packageJson, null, 2)}\n`, "utf8");
  }

  return changed;
}

/**
 * Resolves the current release baseline version.
 * @param {string | null} latestTag - Latest version tag (vX.Y.Z) if available.
 * @param {string} [cwd=process.cwd()] - Project directory for package.json fallback.
 * @returns {string}
 */
export function getCurrentVersion(latestTag, cwd = process.cwd()) {
  if (latestTag) {
    const tagVersion = latestTag.replace(/^v/, "");
    parseVersionString(tagVersion);
    return tagVersion;
  }

  return readPackageVersion(cwd);
}

/**
 * Bumps a semantic version by major, minor, or patch.
 * @param {string} currentVersion - Current semantic version.
 * @param {"major" | "minor" | "patch"} increment - Bump type.
 * @returns {string}
 */
export function bumpVersion(currentVersion, increment) {
  const parsed = parseVersionString(currentVersion);

  if (increment === "major") {
    return `${parsed.major + 1}.0.0`;
  }

  if (increment === "minor") {
    return `${parsed.major}.${parsed.minor + 1}.0`;
  }

  if (increment === "patch") {
    return `${parsed.major}.${parsed.minor}.${parsed.patch + 1}`;
  }

  throw new Error(`Invalid increment: ${increment}`);
}
