#!/usr/bin/env node
import { release } from "../index.js";
import { parseArgs } from "../lib/cli.js";

/**
 * Prints CLI usage information.
 * @returns {void}
 */
function printHelp() {
  console.info(`
🛠️  Usage: semver-release [increment] [options]

Positionals:
  increment           major | minor | patch

Options:
  -i, --ci               Disable prompts and run non-interactively
  -r, --dry-run          Print planned operations without modifying files or git
  -p, --pre-release      Create a pre-release tag (rc.N) instead of a normal release
  -m, --monorepo         Use per-package versions and <package>@<version> tags
      --cwd <path>       Run in a specific project directory (defaults to current directory)
      --packages <selectors> Release named packages; optionally set name:major|minor|patch per package
  -h, --help             Show help
`);
}

async function main() {
  try {
    const parsed = parseArgs(process.argv.slice(2));

    if (parsed.help) {
      printHelp();
      return;
    }

    await release({
      increment: parsed.increment,
      ci: parsed.ci,
      preRelease: parsed.preRelease,
      dryRun: parsed.dryRun,
      monorepo: parsed.monorepo,
      cwd: parsed.cwd,
      packages: parsed.packages,
    });
  } catch (error) {
    console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}

main();
