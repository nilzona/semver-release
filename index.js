import { execSync } from "node:child_process";
import path from "node:path";
import { stdin as input, stdout as output } from "node:process";
import { createInterface } from "node:readline/promises";
import { generateChangelogEntry, prependChangelog } from "./lib/changelog.js";
import { detectCIEnv } from "./lib/ci.js";
import {
  determineIncrement,
  filterRevertedCommits,
  normalizeIncrement,
  parseConventionalCommit,
  splitScopes,
  UNCATEGORIZED_TYPE,
} from "./lib/conventional-commits.js";
import {
  commit as createCommit,
  createTag,
  getCommitsSince,
  getHeadCommit,
  getLatestPackageTag,
  getLatestTag,
  getPackageTagVersion,
  getPushTarget,
  getRemoteUrl,
  isBranchTracked,
  isGitRepository,
  isWorkingTreeClean,
  listPackageTags,
  listTags,
  normalizeRepoUrl,
  push,
  pushMonorepoRelease,
  stageFiles,
} from "./lib/git.js";
import { bumpVersion, getCurrentVersion, updateInternalDependencies, writePackageVersion } from "./lib/version.js";
import { detectWorkspacePatterns, getWorkspacePackages } from "./lib/workspace.js";

/**
 * Strips the npm scope prefix from a package name, returning just the local name.
 * E.g. "@nilzona/semver-release" → "semver-release", "my-pkg" → "my-pkg".
 * @param {string} packageName
 * @returns {string}
 */
function getTagName(packageName) {
  return packageName.replace(/^@[^/]+\//, "");
}

/**
 * Resolves a package's latest `<package-name>@<version>` release tag and its version.
 * @param {{ name: string }} pkg
 * @param {string} cwd
 * @returns {{ latestTag: string | null, versionRef: string | null }}
 */
function resolvePackageTag(pkg, cwd) {
  const latestTag = getLatestPackageTag(pkg.name, cwd);
  return { latestTag, versionRef: getPackageTagVersion(latestTag) };
}

/**
 * Bumps `currentVersion` and keeps bumping while the resulting tag already exists. The latest
 * tag is read from the tags reachable from HEAD, so a maintenance branch may already have tagged
 * the computed version (e.g. `release/1.0.x` tagged v1.0.1 while `main` is still on v1.0.0);
 * skipping past it gives the same version as basing the release on every tag in the repository.
 * @param {string} currentVersion
 * @param {"major" | "minor" | "patch"} increment
 * @param {(version: string) => string} toTag - Maps a version to its tag name.
 * @param {string} cwd
 * @returns {string}
 */
function nextUntaggedVersion(currentVersion, increment, toTag, cwd) {
  let version = bumpVersion(currentVersion, increment);
  while (listTags(toTag(version), cwd).length > 0) {
    const bumped = bumpVersion(version, increment);
    console.warn(`⚠️ Tag ${toTag(version)} already exists on another branch; releasing ${toTag(bumped)} instead.`);
    version = bumped;
  }
  return version;
}

/**
 * Throws when a release tag already exists, before any file is written or committed.
 * @param {string} tag
 * @param {string} cwd
 * @returns {void}
 */
function assertTagAvailable(tag, cwd) {
  if (listTags(tag, cwd).length > 0) {
    throw new Error(`Tag ${tag} already exists. Choose another version.`);
  }
}

/**
 * Parses a package selector with an optional per-package increment.
 * @param {string} selector
 * @returns {{name: string, increment?: "major" | "minor" | "patch"}}
 */
function parsePackageSelector(selector) {
  const trimmed = selector.trim();
  const separatorIndex = trimmed.lastIndexOf(":");
  if (separatorIndex < 0) return { name: trimmed };

  const name = trimmed.slice(0, separatorIndex).trim();
  const increment = trimmed.slice(separatorIndex + 1).trim();
  if (!name || !["major", "minor", "patch"].includes(increment)) {
    throw new Error(`Invalid package selector "${selector}". Expected <name> or <name>:major|minor|patch.`);
  }

  return { name, increment };
}

/**
 * Returns true when the given commit scope matches the package. A scope may list
 * multiple packages comma-separated (e.g. "pkg-a,pkg-b"); the commit matches when
 * any listed entry matches.
 * Matching rules per entry (any of):
 *   1. Exact full name match (e.g. "@nilzona/semver-release")
 *   2. Tag-name match — name without npm scope prefix (e.g. "semver-release")
 *   3. Directory basename match (e.g. the last segment of the package dir)
 * @param {string | null} scope
 * @param {{ name: string, dir: string }} pkg
 * @param {string} tagName - Pre-computed tag name (name without npm scope).
 * @returns {boolean}
 */
function matchesPackage(scope, pkg, tagName) {
  return splitScopes(scope).some((s) => s === pkg.name || s === tagName || s === path.basename(pkg.dir));
}

/**
 * Formats a monorepo release summary table.
 * @param {Array<{pkg: {name: string}, tagName: string, currentVersion: string, increment: string, nextVersion: string, dependencyBump?: boolean}>} items
 * @param {boolean} [numbered=false] - Whether to prefix rows with 1-based index numbers.
 * @returns {void}
 */
function printReleaseTable(items, numbered = false) {
  // Dependency-driven bumps are marked so they're distinguishable from direct releases.
  const bumpLabel = ({ increment, dependencyBump }) => (dependencyBump ? `${increment} (dep)` : increment);
  const colName = items.reduce((max, { tagName }) => Math.max(max, tagName.length), "Package".length);
  const colCurrent = items.reduce((max, { currentVersion }) => Math.max(max, currentVersion.length), "Current".length);
  const colBump = items.reduce((max, item) => Math.max(max, bumpLabel(item).length), "Bump".length);
  const colNext = items.reduce((max, { nextVersion }) => Math.max(max, nextVersion.length), "Next".length);

  const pad = (s, n) => s.padEnd(n);

  if (numbered) {
    console.info(
      `  ${"#".padEnd(3)} ${pad("Package", colName)}  ${pad("Current", colCurrent)}  ${pad("Bump", colBump)}  ${pad("Next", colNext)}`,
    );
    console.info(
      `  ${"─".repeat(3)} ${"─".repeat(colName)}  ${"─".repeat(colCurrent)}  ${"─".repeat(colBump)}  ${"─".repeat(colNext)}`,
    );
    items.forEach((item, i) => {
      const { tagName, currentVersion, nextVersion } = item;
      console.info(
        `  ${String(i + 1).padEnd(3)} ${pad(tagName, colName)}  ${pad(currentVersion, colCurrent)}  ${pad(bumpLabel(item), colBump)}  ${pad(nextVersion, colNext)}`,
      );
    });
  } else {
    console.info(
      `  ${pad("Package", colName)}  ${pad("Current", colCurrent)}  ${pad("Bump", colBump)}  ${pad("Next", colNext)}`,
    );
    console.info(`  ${"─".repeat(colName)}  ${"─".repeat(colCurrent)}  ${"─".repeat(colBump)}  ${"─".repeat(colNext)}`);
    for (const item of items) {
      const { tagName, currentVersion, nextVersion } = item;
      console.info(
        `  ${pad(tagName, colName)}  ${pad(currentVersion, colCurrent)}  ${pad(bumpLabel(item), colBump)}  ${pad(nextVersion, colNext)}`,
      );
    }
  }
}

/**
 * Normalizes the legacy release-it style after:bump hook config.
 * @param {{ [key: string]: string | string[] | undefined } | undefined} hooks
 * @returns {string[]}
 */
function getAfterBumpHooks(hooks) {
  const afterBump = hooks?.["after:bump"];

  if (afterBump == null) {
    return [];
  }

  if (typeof afterBump === "string") {
    return afterBump.trim() ? [afterBump] : [];
  }

  if (Array.isArray(afterBump) && afterBump.every((command) => typeof command === "string")) {
    return afterBump.map((command) => command.trim()).filter(Boolean);
  }

  throw new Error("Invalid hooks.after:bump configuration. Expected a string or array of strings.");
}

/**
 * Runs legacy release hooks after versions are written and before git operations.
 * @param {string[]} commands
 * @param {string} cwd
 * @returns {void}
 */
function runAfterBumpHooks(commands, cwd) {
  for (const command of commands) {
    console.info(`⚙️ Running hooks.after:bump: ${command}`);
    try {
      execSync(command, {
        cwd,
        stdio: "inherit",
        shell: true,
        env: process.env,
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new Error(`hooks.after:bump failed: ${message}`, { cause: error });
    }
  }
}

/**
 * Prints the release commit SHA and tag names that are about to be pushed.
 * @param {string} cwd
 * @param {string[]} tags
 * @returns {void}
 */
function logPushTargets(cwd, tags) {
  console.info(`  - commit: ${getHeadCommit(cwd)}`);
  for (const tag of tags) {
    console.info(`  - tag: ${tag}`);
  }
}

/**
 * Logs the atomic monorepo push contract.
 * @param {string} cwd - Repository root.
 * @param {string[]} packageTags - Package tags in the atomic push.
 * @param {{remote: string, branch: string}} pushTarget - Resolved push target.
 * @returns {void}
 */
function logMonorepoPushTargets(cwd, packageTags, pushTarget) {
  console.info(`  - atomically push ${pushTarget.remote}/${pushTarget.branch} and package tags`);
  console.info(`  - commit: ${getHeadCommit(cwd)}`);
  for (const tag of packageTags) {
    console.info(`  - tag: ${tag}`);
  }
}

/**
 * @typedef {{
 *   pkg: { name: string, dir: string, version: string },
 *   tagName: string,
 *   latestTag: string | null,
 *   scopedCommits: Array<{type: string, scope: string|null, breaking: boolean, message: string, hash: string}>,
 *   increment: string,
 *   currentVersion: string,
 *   nextVersion: string,
 *   dependencyBump?: boolean,
 * }} ReleaseItem
 */

/**
 * Expands the release set with dependents of released packages so their published
 * ranges point at the new versions (changesets-style propagation). Any non-private
 * workspace package that depends on a released package via dependencies,
 * peerDependencies, or optionalDependencies is added with a patch bump. Propagation
 * is transitive: a dependent added this way also pulls in its own dependents.
 * @param {ReleaseItem[]} releaseItems - Directly-triggered releases (from scoped commits).
 * @param {Array<{name: string, dir: string, version: string, internalDependencies?: string[]}>} allPackages - All non-private workspace packages.
 * @param {string} cwd - Repository root.
 * @returns {ReleaseItem[]} Original releases followed by any added dependents.
 */
function addDependentReleases(releaseItems, allPackages, cwd) {
  const byName = new Map(allPackages.map((p) => [p.name, p]));

  // Reverse graph: dependency name → names of packages that depend on it.
  /** @type {Map<string, string[]>} */
  const dependentsOf = new Map();
  for (const pkg of allPackages) {
    for (const depName of pkg.internalDependencies || []) {
      const list = dependentsOf.get(depName) || [];
      list.push(pkg.name);
      dependentsOf.set(depName, list);
    }
  }

  /** @type {Map<string, ReleaseItem>} */
  const releasing = new Map(releaseItems.map((item) => [item.pkg.name, item]));
  // For propagated packages only: the set of "<pkg>@<version>" that triggered them.
  /** @type {Map<string, Set<string>>} */
  const triggeredBy = new Map();
  const queue = releaseItems.map((item) => item.pkg.name);

  while (queue.length > 0) {
    const name = queue.shift();
    const source = releasing.get(name);
    const triggerLabel = `${getTagName(name)}@${source.nextVersion}`;

    for (const depName of dependentsOf.get(name) || []) {
      // Record provenance so an already-propagated dependent lists every trigger.
      if (triggeredBy.has(depName)) {
        triggeredBy.get(depName).add(triggerLabel);
      }
      if (releasing.has(depName)) continue;

      const pkg = byName.get(depName);
      if (!pkg) continue;

      const tagName = getTagName(pkg.name);
      const { latestTag, versionRef } = resolvePackageTag(pkg, cwd);
      const currentVersion = getCurrentVersion(versionRef, pkg.dir);
      const nextVersion = nextUntaggedVersion(currentVersion, "patch", (v) => `${pkg.name}@${v}`, cwd);

      triggeredBy.set(depName, new Set([triggerLabel]));
      releasing.set(depName, {
        pkg,
        tagName,
        latestTag,
        scopedCommits: [],
        increment: "patch",
        currentVersion,
        nextVersion,
        dependencyBump: true,
      });
      queue.push(depName);
    }
  }

  // Give each propagated package a changelog entry describing why it was bumped.
  for (const [name, triggers] of triggeredBy) {
    const item = releasing.get(name);
    item.scopedCommits = [
      {
        type: "chore",
        scope: item.tagName,
        breaking: false,
        message: `update dependencies (${[...triggers].toSorted().join(", ")})`,
        hash: "deps",
      },
    ];
  }

  return [...releasing.values()];
}

/**
 * Interactive confirmation loop for monorepo releases. Allows the user to
 * confirm, abort, edit individual package versions, or add unplanned packages.
 * @param {ReleaseItem[]} releaseItems - Current list of planned releases.
 * @param {Array<{name: string, dir: string, version: string}>} allPackages - All workspace packages.
 * @param {string} cwd - Repository root (used to read package versions for added packages).
 * @returns {Promise<ReleaseItem[]>}
 */
async function resolveMonorepoReleases(releaseItems, allPackages, cwd) {
  if (!input.isTTY || !output.isTTY) {
    throw new Error("Interactive release requires a TTY. Use --ci to disable prompts.");
  }

  async function promptLoop(currentItems) {
    console.info("\n📋 Detected releases:\n");
    printReleaseTable(currentItems, true);

    const rl = createInterface({ input, output });
    let answer;
    try {
      answer = await rl.question("\nConfirm releases? [Y/n/edit]: ");
    } finally {
      rl.close();
    }

    const normalized = answer.trim().toLowerCase();

    if (normalized === "" || normalized === "y" || normalized === "yes") {
      return currentItems;
    }

    if (normalized === "n" || normalized === "no") {
      throw new Error("Release aborted by user");
    }

    if (normalized === "edit") {
      const rl2 = createInterface({ input, output });
      let editAnswer;
      try {
        editAnswer = await rl2.question("Edit package number (or 'add' to bump another): ");
      } finally {
        rl2.close();
      }

      if (editAnswer.trim().toLowerCase() === "add") {
        const updatedReleaseItems = await addPackageInteractive(currentItems, allPackages, cwd);
        return promptLoop(updatedReleaseItems);
      }

      const num = parseInt(editAnswer.trim(), 10);
      if (!Number.isNaN(num) && num >= 1 && num <= currentItems.length) {
        const editedItem = await editReleaseItemInteractive(currentItems[num - 1], cwd);
        const updatedReleaseItems = currentItems.map((item, index) => (index === num - 1 ? editedItem : item));
        return promptLoop(updatedReleaseItems);
      }

      console.info(`⚠️ Invalid selection: ${editAnswer.trim()}`);
      return promptLoop(currentItems);
    }

    // Re-display the table for any other input.
    return promptLoop(currentItems);
  }

  return promptLoop(releaseItems);
}

/**
 * Prompts the user to select and add an unplanned package to the release list.
 * @param {ReleaseItem[]} releaseItems
 * @param {Array<{name: string, dir: string, version: string}>} allPackages
 * @param {string} cwd
 * @returns {Promise<ReleaseItem[]>}
 */
async function addPackageInteractive(releaseItems, allPackages, cwd) {
  const alreadyReleasing = new Set(releaseItems.map((r) => r.pkg.name));
  const candidates = allPackages.filter((p) => !alreadyReleasing.has(p.name));

  if (candidates.length === 0) {
    console.info("ℹ️ All workspace packages are already included in this release.");
    return releaseItems;
  }

  const rl = createInterface({ input, output });
  try {
    const pkgName = await rl.question("Package to add: ");
    const pkg = candidates.find(
      (p) =>
        p.name === pkgName.trim() || getTagName(p.name) === pkgName.trim() || path.basename(p.dir) === pkgName.trim(),
    );

    if (!pkg) {
      console.info(`⚠️ Package "${pkgName.trim()}" not found in workspace or already being released.`);
      return releaseItems;
    }

    const incAnswer = await rl.question("Increment (major/minor/patch): ");
    const increment = normalizeIncrement(incAnswer.trim());
    if (!increment) {
      console.info(`⚠️ Invalid increment: ${incAnswer.trim()}`);
      return releaseItems;
    }

    const message = await rl.question("Changelog message: ");

    const tagName = getTagName(pkg.name);
    const { latestTag, versionRef } = resolvePackageTag(pkg, cwd);
    const currentVersion = getCurrentVersion(versionRef, pkg.dir);
    const nextVersion = nextUntaggedVersion(currentVersion, increment, (v) => `${pkg.name}@${v}`, cwd);

    /** @type {ReleaseItem} */
    const newItem = {
      pkg,
      tagName,
      latestTag,
      scopedCommits: message.trim()
        ? [{ type: "chore", scope: tagName, breaking: false, message: message.trim(), hash: "manual" }]
        : [],
      increment,
      currentVersion,
      nextVersion,
    };

    console.info(`✅ Added ${tagName} (${currentVersion} → ${nextVersion}).`);
    return [...releaseItems, newItem];
  } finally {
    rl.close();
  }
}

/**
 * Prompts the user to change the increment or set a specific version for one release item.
 * @param {ReleaseItem} item
 * @param {string} cwd - Repository root, used to skip versions that are already tagged.
 * @returns {Promise<ReleaseItem>}
 */
async function editReleaseItemInteractive(item, cwd) {
  let nextItem = item;
  const rl = createInterface({ input, output });
  try {
    const answer = await rl.question(`${item.tagName} — new increment [${item.increment}] or specific version: `);
    const trimmed = answer.trim();

    if (!trimmed) {
      return nextItem;
    }

    const inc = normalizeIncrement(trimmed);
    if (inc) {
      nextItem = {
        ...item,
        increment: inc,
        nextVersion: nextUntaggedVersion(item.currentVersion, inc, (v) => `${item.pkg.name}@${v}`, cwd),
      };
    } else if (isSemanticVersion(trimmed)) {
      nextItem = {
        ...item,
        nextVersion: trimmed,
        increment: "custom",
      };
    } else {
      console.info(`⚠️ Invalid input: "${trimmed}". Must be major/minor/patch or a valid version.`);
    }
  } finally {
    rl.close();
  }

  return nextItem;
}

/**
 * Executes the release flow for all packages in a monorepo.
 * @param {{
 *   increment?: "major" | "minor" | "patch",
 *   dryRun?: boolean,
 *   ci?: boolean,
 *   cwd?: string,
 *   preRelease?: boolean,
 *   packages?: string[],
 *   hooks?: { [key: string]: string | string[] | undefined },
 * }} options
 * @param {{ isMonorepo: boolean, patterns: string[] }} workspaceInfo
 * @returns {Promise<void>}
 */
async function releaseMonorepo(options, workspaceInfo) {
  const cwd = options.cwd || process.cwd();
  const dryRun = Boolean(options.dryRun);
  const ci = Boolean(options.ci) || detectCIEnv();

  // 1. Discover packages
  const allPackages = getWorkspacePackages(cwd, workspaceInfo.patterns);

  if (allPackages.length === 0) {
    console.info("ℹ️ No releasable packages found (all are private or no packages matched).");
    return;
  }

  // 2. Apply --packages filters
  let packagesToConsider = allPackages;
  const packageIncrements = new Map();
  if (options.packages && options.packages.length > 0) {
    const selectors = [...new Set(options.packages.map((name) => name.trim()).filter(Boolean))].map(
      parsePackageSelector,
    );
    const selectedPackages = new Set();
    const unknownSelectors = [];

    for (const selector of selectors) {
      const matches = allPackages.filter(
        (p) =>
          p.name === selector.name || getTagName(p.name) === selector.name || path.basename(p.dir) === selector.name,
      );
      if (matches.length === 0) {
        unknownSelectors.push(selector.name);
      } else {
        for (const pkg of matches) {
          selectedPackages.add(pkg);
          if (selector.increment) {
            const existingIncrement = packageIncrements.get(pkg);
            if (existingIncrement && existingIncrement !== selector.increment) {
              throw new Error(`Conflicting increments specified for package "${pkg.name}".`);
            }
            packageIncrements.set(pkg, selector.increment);
          }
        }
      }
    }

    if (unknownSelectors.length > 0) {
      throw new Error(`Package(s) not found in workspace: ${unknownSelectors.join(", ")}`);
    }

    packagesToConsider = [...selectedPackages];
  }

  const pushTarget = getPushTarget(cwd);
  const remoteUrl = normalizeRepoUrl(getRemoteUrl(cwd, pushTarget.remote));

  // 3. Per-package: fetch commits since last tag, filter by scope, compute bump
  /** @type {ReleaseItem[]} */
  const releaseItems = [];
  const allScopesInCommits = new Set();

  for (const pkg of packagesToConsider) {
    const tagName = getTagName(pkg.name);
    const { latestTag, versionRef } = resolvePackageTag(pkg, cwd);
    // Sequential on purpose: avoids holding several full histories in memory at once.
    // oxlint-disable-next-line no-await-in-loop
    const rawCommits = await getCommitsSince(latestTag, cwd);
    const parsed = getParsedCommits(rawCommits);

    for (const c of parsed) {
      for (const s of splitScopes(c.scope)) allScopesInCommits.add(s);
    }

    const scopedCommits = parsed.filter((c) => matchesPackage(c.scope, pkg, tagName));
    const packageIncrement = packageIncrements.get(pkg);

    if (scopedCommits.length !== 0 || packageIncrement) {
      const increment = packageIncrement || normalizeIncrement(options.increment) || determineIncrement(scopedCommits);
      const currentVersion = getCurrentVersion(versionRef, pkg.dir);
      const nextVersion = nextUntaggedVersion(currentVersion, increment, (v) => `${pkg.name}@${v}`, cwd);

      releaseItems.push({ pkg, tagName, latestTag, scopedCommits, increment, currentVersion, nextVersion });
    }
  }

  // Warn about commit scopes that didn't match any known package (only in non-CI mode)
  if (!ci) {
    const knownScopes = new Set(packagesToConsider.flatMap((p) => [p.name, getTagName(p.name), path.basename(p.dir)]));
    for (const scope of allScopesInCommits) {
      if (!knownScopes.has(scope)) {
        console.warn(`⚠️ Commit scope "${scope}" did not match any workspace package — skipping.`);
      }
    }
  }

  if (releaseItems.length === 0) {
    console.info("ℹ️ No packages to release. No scoped commits found since last tags.");
    return;
  }

  // 3b. Propagate releases to dependents so internal (workspace) ranges stay
  // consistent — a package depending on a bumped one is re-released with a patch.
  const expandedReleaseItems = addDependentReleases(releaseItems, allPackages, cwd);

  // 4. Handle pre-release versions
  if (options.preRelease) {
    for (const item of expandedReleaseItems) {
      const baseVersion = item.nextVersion;
      const tags = listPackageTags(item.pkg.name, `${baseVersion}-rc*`, cwd);
      let max = 0;
      const rcRe = /-rc\.(\d+)$/;
      for (const t of tags) {
        const m = rcRe.exec(t);
        if (m) {
          const n = Number(m[1]);
          if (Number.isFinite(n) && n > max) max = n;
        }
      }
      item.nextVersion = `${baseVersion}-rc.${max + 1}`;
      item.increment = "pre-release";
    }
  }

  // 5. Interactive confirmation (non-CI only)
  let confirmedReleaseItems = expandedReleaseItems;
  if (!ci) {
    console.info("\n📦 Monorepo detected");
    confirmedReleaseItems = await resolveMonorepoReleases(expandedReleaseItems, allPackages, cwd);
  }

  // Versions edited at the prompt are checked here, before anything is written or committed.
  for (const { pkg, nextVersion } of confirmedReleaseItems) {
    assertTagAvailable(`${pkg.name}@${nextVersion}`, cwd);
  }

  // 6. Print summary
  console.info(`\n📦 Monorepo detected`);
  console.info(`📋 Packages to release:\n`);
  printReleaseTable(confirmedReleaseItems);

  if (dryRun) {
    console.info(
      `\n🧪 [dry-run] Would create commit: chore(release): release ${confirmedReleaseItems.length} package(s)`,
    );
    if (options.hooks?.["after:bump"]) {
      console.info("🧪 [dry-run] Would run after:bump hooks:");
      for (const hook of getAfterBumpHooks(options.hooks)) {
        console.info(`  - ${hook}`);
      }
    }

    console.info("🧪 [dry-run] Would create tags:");
    for (const { pkg, nextVersion } of confirmedReleaseItems) {
      console.info(`  - ${pkg.name}@${nextVersion}`);
    }
    console.info(`🧪 [dry-run] Would atomically push ${pushTarget.remote}/${pushTarget.branch} and all package tags.`);
    return;
  }

  // 7. Write files and stage
  const afterBumpHooks = getAfterBumpHooks(options.hooks);
  const filesToStage = [];
  // Versions of every package being released, used to rewrite internal ranges.
  const releasedVersions = Object.fromEntries(confirmedReleaseItems.map((item) => [item.pkg.name, item.nextVersion]));
  for (const item of confirmedReleaseItems) {
    const compareUrl =
      remoteUrl && item.latestTag
        ? `${remoteUrl}/compare/${item.latestTag}...${item.pkg.name}@${item.nextVersion}`
        : null;
    const changelogEntry = generateChangelogEntry(item.nextVersion, item.scopedCommits, new Date(), compareUrl);

    writePackageVersion(item.nextVersion, item.pkg.dir);
    updateInternalDependencies(releasedVersions, item.pkg.dir);
    prependChangelog(changelogEntry, item.pkg.dir);

    const relDir = path.relative(cwd, item.pkg.dir);
    filesToStage.push(path.join(relDir, "package.json"));
    filesToStage.push(path.join(relDir, "CHANGELOG.md"));
  }

  if (afterBumpHooks.length > 0) {
    runAfterBumpHooks(afterBumpHooks, cwd);
  }

  // 8. Single release commit + one tag per package
  stageFiles(afterBumpHooks.length > 0 ? ["."] : filesToStage, cwd);
  createCommit(`chore(release): release ${confirmedReleaseItems.length} package(s)`, cwd);
  const createdTags = [];
  for (const { pkg, nextVersion } of confirmedReleaseItems) {
    const createdTag = `${pkg.name}@${nextVersion}`;
    createTag(createdTag, cwd);
    createdTags.push(createdTag);
  }
  // 9. Push
  if (ci) {
    console.info("🚀 Pushing monorepo release to remote (CI mode)...");
    logMonorepoPushTargets(cwd, createdTags, pushTarget);
    pushMonorepoRelease(cwd, createdTags, pushTarget);
  } else {
    if (!input.isTTY || !output.isTTY) {
      throw new Error("Interactive push requires a TTY. Use --ci to push automatically.");
    }
    const rlPush = createInterface({ input, output });
    try {
      const answer = await rlPush.question("⬆️ Push to git? [Y/n]: ");
      const normalized = answer.trim().toLowerCase();
      const doPush = normalized === "" || normalized === "y" || normalized === "yes";
      if (doPush) {
        console.info("⬆️ Pushing monorepo release to remote...");
        logMonorepoPushTargets(cwd, createdTags, pushTarget);
        pushMonorepoRelease(cwd, createdTags, pushTarget);
      } else {
        console.info("ℹ️ Skipping push.");
      }
    } finally {
      rlPush.close();
    }
  }
}

// Accept semantic versions with optional prerelease suffix like -rc.1
const SEMVER_RE = /^\d+\.\d+\.\d+(?:-rc\.\d+)?$/;

/**
 * Validates an x.y.z semantic version string.
 * @param {string} version - Version candidate.
 * @returns {boolean}
 */
function isSemanticVersion(version) {
  return SEMVER_RE.test(version);
}

/**
 * Resolves the target release version in interactive mode unless CI mode is enabled.
 * @param {{currentVersion: string, suggestedVersion: string, ci?: boolean}} options - Prompt options.
 * @returns {Promise<string>}
 */
async function resolveReleaseVersion(options) {
  if (options.ci) {
    return options.suggestedVersion;
  }

  if (!input.isTTY || !output.isTTY) {
    throw new Error("Interactive release requires a TTY. Use --ci to disable prompts.");
  }

  console.info(`🔎 Current version: ${options.currentVersion}`);
  console.info(`✨ Suggested next version: ${options.suggestedVersion}`);

  const rl = createInterface({ input, output });
  try {
    const entered = await rl.question(`Version to release [${options.suggestedVersion}]: `);
    const selected = entered.trim() || options.suggestedVersion;

    if (!isSemanticVersion(selected)) {
      throw new Error(`Invalid semantic version: ${selected}`);
    }

    const confirmation = await rl.question(`🚀 Proceed with release v${selected}? [Y/n]: `);
    const normalized = confirmation.trim().toLowerCase();
    const proceed = normalized === "" || normalized === "y" || normalized === "yes";

    if (!proceed) {
      throw new Error("Release aborted by user");
    }

    return selected;
  } finally {
    rl.close();
  }
}

/**
 * Parses commit metadata into changelog-ready records. Commits that follow the
 * conventional commit format keep their parsed type/scope; everything else is
 * kept as an "uncategorized" entry so it still appears in the changelog.
 * Commits with an empty subject are dropped.
 * @param {Array<{hash: string, subject: string, body: string}>} commits - Raw commit records from git log.
 * @returns {Array<{type: string, scope: string | null, breaking: boolean, message: string, hash: string}>}
 */
function getParsedCommits(commits) {
  return filterRevertedCommits(commits)
    .map((commit) => {
      const parsed = parseConventionalCommit(commit.subject, commit.body);
      if (parsed) {
        return {
          ...parsed,
          hash: commit.hash,
        };
      }

      // Non-conventional commits are still surfaced, grouped under "Uncategorized".
      if (!commit.subject) {
        return null;
      }

      return {
        type: UNCATEGORIZED_TYPE,
        scope: null,
        breaking: false,
        message: commit.subject,
        hash: commit.hash,
      };
    })
    .filter(Boolean);
}

/**
 * Executes the release flow: compute version bump, optionally prompt for version, update files, and create commit/tag.
 * @param {{increment?: "major" | "minor" | "patch", version?: string, dryRun?: boolean, ci?: boolean, cwd?: string, packages?: string[], preRelease?: boolean, monorepo?: boolean, hooks?: { [key: string]: string | string[] | undefined }}} [options={}] - Release options.
 * @returns {Promise<void>}
 */
export async function release(options = {}) {
  const cwd = options.cwd || process.cwd();
  const dryRun = Boolean(options.dryRun);
  // Honor explicit option, otherwise detect CI environment automatically.
  const ci = Boolean(options.ci) || detectCIEnv();

  // Ensure we're inside a git repo
  if (!isGitRepository(cwd)) {
    console.error("❌ Not a git repository. semver-release requires a git repository to run.");
    throw new Error("Not a git repository");
  }

  // Ensure working tree is clean
  if (!isWorkingTreeClean(cwd)) {
    console.error("⚠️ Git working tree is not clean. Commit or stash changes before running release.");
    throw new Error("Git working tree not clean");
  }

  // Ensure current branch has an upstream tracking branch
  if (!isBranchTracked(cwd)) {
    console.error("⚠️ Current branch has no upstream. Set an upstream with 'git push -u origin <branch>' and retry.");
    throw new Error("Current branch has no upstream");
  }

  // Detect monorepo and delegate when applicable
  const workspaceInfo = { isMonorepo: false, patterns: [] };
  if (options.monorepo) {
    workspaceInfo.isMonorepo = true;
    workspaceInfo.patterns = detectWorkspacePatterns(cwd);
  }
  if (workspaceInfo.isMonorepo) {
    await releaseMonorepo({ ...options, ci, dryRun }, workspaceInfo);
    return;
  }

  const latestTag = getLatestTag(cwd);
  const commits = await getCommitsSince(latestTag, cwd);
  const parsedCommits = getParsedCommits(commits);

  const increment = normalizeIncrement(options.increment) || determineIncrement(parsedCommits);
  const currentVersion = getCurrentVersion(latestTag, cwd);
  const computedVersion = nextUntaggedVersion(currentVersion, increment, (v) => `v${v}`, cwd);
  const suggestedVersion = options.version || computedVersion;

  if (!isSemanticVersion(suggestedVersion)) {
    throw new Error(`Invalid semantic version: ${suggestedVersion}`);
  }

  let nextVersion;

  if (options.preRelease) {
    // compute next rc.N for the computed base version
    const baseVersion = computedVersion;
    const pattern = `v${baseVersion}-rc*`;
    const tags = listTags(pattern, cwd);
    let max = 0;
    const rcRe = /-rc\.(\d+)$/;
    for (const t of tags) {
      const m = rcRe.exec(t);
      if (m) {
        const n = Number(m[1]);
        if (Number.isFinite(n) && n > max) max = n;
      }
    }
    const nextRc = max + 1;
    const suggestedPrerelease = `${baseVersion}-rc.${nextRc}`;

    // If running interactively, allow the user to confirm or change the prerelease version.
    if (ci) {
      nextVersion = options.version || suggestedPrerelease;
    } else {
      nextVersion = await resolveReleaseVersion({
        currentVersion,
        suggestedVersion: options.version || suggestedPrerelease,
        ci,
      });
    }
  } else {
    nextVersion = await resolveReleaseVersion({
      currentVersion,
      suggestedVersion,
      ci,
    });
  }

  // An explicit or prompted version is checked here, before anything is written or committed.
  assertTagAvailable(`v${nextVersion}`, cwd);

  const remoteUrl = normalizeRepoUrl(getRemoteUrl(cwd));
  const compareUrl = remoteUrl && latestTag ? `${remoteUrl}/compare/${latestTag}...v${nextVersion}` : null;
  const changelogEntry = generateChangelogEntry(nextVersion, parsedCommits, new Date(), compareUrl);

  const afterBumpHooks = getAfterBumpHooks(options.hooks);

  if (dryRun) {
    console.info(`🧪 [dry-run] current version: ${currentVersion}`);
    console.info(`🧪 [dry-run] next version: ${nextVersion}`);
    console.info(`🧪 [dry-run] commit message: chore(release): v${nextVersion}`);
    console.info(`🧪 [dry-run] tag name: v${nextVersion}`);
    console.info("🧪 [dry-run] changelog entry:\n");
    if (afterBumpHooks.length > 0) {
      console.info("🧪 [dry-run] would run after:bump hooks:");
      for (const hook of afterBumpHooks) {
        console.info(`  - ${hook}`);
      }
    }
    console.info(changelogEntry);
    return;
  }

  writePackageVersion(nextVersion, cwd);
  prependChangelog(changelogEntry, cwd);

  if (afterBumpHooks.length > 0) {
    runAfterBumpHooks(afterBumpHooks, cwd);
  }

  stageFiles(afterBumpHooks.length > 0 ? ["."] : ["package.json", "CHANGELOG.md"], cwd);
  createCommit(`chore(release): v${nextVersion}`, cwd);
  const createdTag = `v${nextVersion}`;
  createTag(createdTag, cwd);

  // Push commits and tags
  if (ci) {
    console.info("🚀 Pushing commits and tags to remote (CI mode)...");
    logPushTargets(cwd, [createdTag]);
    push(cwd, [createdTag]);
  } else {
    if (!input.isTTY || !output.isTTY) {
      throw new Error("Interactive push requires a TTY. Use --ci to push automatically.");
    }

    const rlPush = createInterface({ input, output });
    try {
      const answer = await rlPush.question("⬆️ Push to git? [Y/n]: ");
      const normalized = answer.trim().toLowerCase();
      const doPush = normalized === "" || normalized === "y" || normalized === "yes";
      if (doPush) {
        console.info("⬆️ Pushing commits and tags to remote...");
        logPushTargets(cwd, [createdTag]);
        push(cwd, [createdTag]);
      } else {
        console.info("ℹ️ Skipping push.");
      }
    } finally {
      rlPush.close();
    }
  }
}

export { detectCIEnv };

export default {
  release,
  detectCIEnv,
};
