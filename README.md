# `@nilzona/semver-release`

Zero-dependency release utility for projects that follow conventional commits.

It computes the next semantic version from git history, updates `package.json`, prepends `CHANGELOG.md`, creates a release commit, and creates a version tag. Supports both single-package repos and monorepos.

## Quick Start

```shell
# dry-run from current project
pnpx @nilzona/semver-release --dry-run

# force a major bump
pnpx @nilzona/semver-release major

# monorepo: dry-run CI mode
pnpx @nilzona/semver-release --monorepo --ci --dry-run

# monorepo: release only selected packages
pnpx @nilzona/semver-release --monorepo --packages semver-release,frontend-tools

# monorepo: force different release increments per package
pnpx @nilzona/semver-release --monorepo --ci --packages name-a:minor,name-b:patch
```

```js
import { release } from "@nilzona/semver-release";

await release({ dryRun: true });
```

## Install

Install as a dev dependency:

```shell
pnpm add -D @nilzona/semver-release
```

Add to `package.json` scripts section.

```json
{
  "scripts": {
    "release": "semver-release"
  }
}
```

CLI options:

- `major | minor | patch` (positional override)
- `-i, --ci` (disable prompts)
- `-r, --dry-run`
- `-p, --pre-release` (create prerelease, e.g. 1.2.3-rc.N)
- `-m, --monorepo` (use per-package versions and tags)
- `--cwd <path>`
- `--packages <selectors>` (monorepo: comma-separated package names, optionally suffixed with `:major`, `:minor`, or `:patch`)
- `-h, --help`

By default, the CLI is interactive: it shows the suggested version, lets you edit it, and asks for confirmation before proceeding.

## API

### `release(options)`

Runs the full release flow. Single-package mode is the default; set `options.monorepo` to opt into monorepo mode.

- `options.increment?: "major" | "minor" | "patch"`
- `options.version?: string`
- `options.ci?: boolean`
- `options.dryRun?: boolean`
- `options.monorepo?: boolean`
- `options.cwd?: string`
- `options.packages?: string[]` — monorepo only: release only these packages; use `name:major`, `name:minor`, or `name:patch` to force a package release and override its commit-derived bump. A per-package increment takes precedence over the positional increment.
- `options.preRelease?: boolean`
- `options.hooks?: { "after:bump"?: string | string[] }` — run legacy release-it compatible commands after version files are updated and before git staging/commit/tag

Returns `Promise<void>`.

## Release behavior

### 1. Resolve release range

- Reads the latest tag matching `v*` (single-package) or `<pkg>@*` (monorepo) among the tags reachable from `HEAD`, so a release from a maintenance branch continues from that branch's own latest tag.
- Reads commits since that tag (or full history when no tag exists).

### 2. Parse conventional commits

Recognized types:

- `feat`
- `fix`
- `chore`
- `docs`
- `style`
- `refactor`
- `perf`
- `test`
- `build`
- `ci`
- `revert`

Breaking changes are detected by:

- `!` in the subject (example: `feat!: ...`)
- `BREAKING CHANGE:` in the commit body

Commits that do not match the conventional-commit format are **not** dropped. They are collected and rendered in the changelog under an `Uncategorized` section (single-package mode). They never affect the version bump. In monorepo mode they have no scope, so they cannot be attributed to a package and are not included in any per-package changelog.

Merge commits are the exception: they are excluded entirely (via `git log --no-merges`) since they carry no conventional-commit meaning and only add noise.

Standard Git revert commits (`Revert "..."` with a `This reverts commit <sha>.` body) cancel the referenced commit when both are in the release range. Neither commit affects the version bump or appears in the changelog. A revert whose target predates the latest release remains in the release notes because it represents a change relative to the released version.

### 3. Determine version bump

If `options.increment` is provided, it is used.

Otherwise:

- any breaking change -> `major`
- else any `feat` -> `minor`
- else -> `patch`

### 4. Compute next version

- Baseline is latest tag (`vX.Y.Z`) when available
- Fallback baseline is `package.json` version
- If the computed version is already tagged on another branch (e.g. a maintenance branch released `v1.0.1` while `main` is still on `v1.0.0`), the bump is repeated until the tag is free, and a warning names the skipped tag
- An explicit `--version`, or a version entered at the prompt, that is already tagged fails before any file is written or committed

### 5. Generate and prepend changelog entry

Every commit type gets its own section, rendered in this order:

- `Features` (`feat`)
- `Bug Fixes` (`fix`)
- `Performance Improvements` (`perf`)
- `Refactorings` (`refactor`)
- `Documentation` (`docs`)
- `Code style` (`style`)
- `Tests` (`test`)
- `Build` (`build`)
- `Continuous Integration` (`ci`)
- `Chore Work` (`chore`)
- `Reverts` (`revert`)
- `Uncategorized` — commits that don't follow the conventional-commit format (e.g. `update stuff`, `wip`). Merge commits are excluded.

Only sections that contain at least one commit are rendered. If the release range contains no commits at all, a placeholder note is written under `Chore Work` instead.

Entry format:

- `## <version> (<YYYY-MM-DD>)`
- grouped bullets per section

### 6. Persist release (non-dry-run)

- Update `package.json` version
- Prepend `CHANGELOG.md`
- Run `hooks.after:bump` commands, if configured
- `git add package.json CHANGELOG.md`
- `git commit -m "chore(release): v<version>"`
- `git tag v<version>`
- Log the release commit SHA and created tag names before pushing the tracked branch and release tags

Single-package releases retain the existing push behavior. Monorepo releases
atomically push the tracked branch and all package tags together.

When `hooks.after:bump` is used, the release commit stages the full working tree after the hook runs. The release flow starts from a clean git state, so this picks up any extra files your hook updates, matching the old `release-it` behavior.

Example:

```json
{
  "scripts": {
    "release": "semver-release --hooks.after:bump='node tools/bump-versions.js'"
  }
}
```

## Dry run mode

When `dryRun: true`, the library prints:

- current version
- next version
- commit message
- tag name
- generated changelog entry

No files are changed and no git commands that mutate state are executed.

## Monorepo support

Enable monorepo mode with `--monorepo` in the CLI or `monorepo: true` in the API. The tool then detects workspace packages from either:

- `pnpm-workspace.yaml` with a `packages` field, or
- `package.json` with a `workspaces` array.

`--packages` values select package names after workspace discovery. They are not
used as workspace glob patterns.

### Scoped commits

Each conventional commit is routed to a package by its scope:

```text
feat(pkg-a): add --packages flag    → targets pkg-a
fix(pkg-b): resolve CSS conflict    → targets pkg-b
fix: typo in README                 → unscoped, not released
```

Scope matching rules (first match wins):

1. Exact `package.json` `name` match (e.g. `@nilzona/semver-release`)
2. Name without npm scope prefix (e.g. `semver-release`)
3. Directory basename (e.g. the last segment of the package directory)

A single commit can target multiple packages by listing their scopes
comma-separated. Each listed scope is matched independently, so the commit
triggers a release for every package it names:

```text
feat(pkg-a,pkg-b): shared change  → releases both pkg-a and pkg-b
```

### Tag format

| Mode                         | Tag format               | Example                              |
| ---------------------------- | ------------------------ | ------------------------------------ |
| Single repo                  | `v<version>`             | `v1.2.0`                             |
| Monorepo package             | `<pkg>@<version>`        | `@nilzona/semver-release@0.3.0`      |
| Monorepo package pre-release | `<pkg>@<version>-rc.<n>` | `@nilzona/semver-release@0.3.0-rc.1` |

`<pkg>` is the full npm package name, including any scope (the same format pnpm and
changesets use). Scope-less tags such as `semver-release@0.3.0` are not recognized
for scoped packages; to migrate, create a `<full-name>@<version>` tag on the same
commit as each existing scope-less tag.

### Atomic monorepo push

The effective push destination and every package tag are pushed in one
`git push --atomic` command. Remote selection follows Git's normal precedence:
`branch.<name>.pushRemote`, then `remote.pushDefault`, then
`branch.<name>.remote`, with `origin` as the fallback. The destination branch
continues to follow the repository's `push.default` and push-refspec
configuration, so the release does not assume `origin/main`.

This guarantees that downstream workflows triggered by the branch push observe
the release commit only after all package tags exist. If any ref cannot be
updated, the atomic push fails without advancing the remote branch or creating
any package tags.

The monorepo release commit subject is stable and can be used to distinguish
these batch releases from single-package releases:

```text
chore(release): release <N> package(s)
```

Single-package release commits continue to use `chore(release): v<version>`.

### Private packages

Packages with `"private": true` are automatically excluded.

### Internal dependencies (workspace protocol)

When a released package is depended on by another workspace package, that
dependent is automatically re-released with a **patch** bump so its published
range points at the new version — the same propagation `changesets` performs.

- Dependents are discovered through `dependencies`, `peerDependencies`, and
  `optionalDependencies`. `devDependencies` are ignored (they don't affect
  published consumers).
- Propagation is transitive: if `c` depends on `a` and `a` depends on `b`, a
  release of `b` also releases `a` and `c`.
- A package that already has its own scoped commits keeps its own (possibly
  larger) bump instead of being downgraded to a patch.
- Symbolic `workspace:` ranges (`workspace:*`, `workspace:^`, `workspace:~`) are
  left untouched on disk — pnpm resolves them to concrete versions at publish
  time. Pinned `workspace:` ranges and plain semver ranges are rewritten in
  place, preserving any operator.

For example, if `frontend-utility` bumps and `frontend-tools` depends on it via
`workspace:^`, `frontend-tools` is re-released with a patch so its published
`^x.y.z` reflects the new `frontend-utility`:

```text
  Package            Current   Bump         Next
  ─────────────────  ────────  ───────────  ────────
  frontend-utility   1.0.0     minor        1.1.0
  frontend-tools     5.2.0     patch (dep)  5.2.1
```

### Single release commit

All package bumps are grouped into one commit:

```text
chore(release): release 2 package(s)
```

### Interactive monorepo mode

Running without `--ci` shows an interactive summary table:

```text
📦 Monorepo detected
📋 Detected releases:

  #  Package            Current   Bump    Next
  ─  ─────────────────  ────────  ──────  ────────
  1  frontend-tools     1.5.0     minor   1.6.0
  2  semver-release     0.2.0     patch   0.2.1

Confirm releases? [Y/n/edit]:
```

Type `edit` to adjust individual package versions or add unplanned packages.

### Dry run example

```bash
$ semver-release --ci --dry-run

📦 Monorepo detected
📋 Packages to release:

  Package            Current   Bump    Next
  ─────────────────  ────────  ──────  ────────
  frontend-tools     1.5.0     minor   1.6.0
  semver-release     0.2.0     patch   0.2.1

🧪 [dry-run] Would create commit: chore(release): release 2 package(s)
🧪 [dry-run] Would create tags:
  - frontend-tools@1.6.0
  - semver-release@0.2.1
🧪 [dry-run] Would atomically push origin/main and all package tags.
```

## Requirements

- Node.js `>=22.18`
- A git repository with full history and tags (in GitHub Actions, `actions/checkout` with `fetch-depth: 0`). In a shallow clone, tags outside the fetched history are not reachable from `HEAD`, so the release falls back to the `package.json` version
- A `package.json` in the target working directory
