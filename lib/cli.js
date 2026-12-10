import path from "node:path";
import { parseArgs as parseNodeArgs } from "node:util";
import { detectCIEnv } from "./ci.js";

/**
 * Parses CLI arguments into release options.
 * @param {string[]} argv - Arguments excluding the Node executable and script path.
 * @returns {{increment?: "major" | "minor" | "patch", ci: boolean, dryRun: boolean, monorepo: boolean, cwd: string, packages?: string[], help: boolean}}
 */
export function parseArgs(argv) {
  const parsed = parseNodeArgs({
    args: argv,
    allowPositionals: true,
    strict: true,
    options: {
      help: {
        type: "boolean",
        short: "h",
      },
      ci: {
        type: "boolean",
        short: "i",
      },
      "pre-release": {
        type: "boolean",
        short: "p",
      },
      "dry-run": {
        type: "boolean",
        short: "r",
      },
      monorepo: {
        type: "boolean",
        short: "m",
      },
      cwd: {
        type: "string",
      },
      packages: {
        type: "string",
      },
    },
  });

  if (parsed.positionals.length > 1) {
    throw new Error(`Unknown argument: ${parsed.positionals[1]}`);
  }

  let increment;
  if (parsed.positionals.length === 1) {
    const candidate = parsed.positionals[0];
    if (candidate !== "major" && candidate !== "minor" && candidate !== "patch") {
      throw new Error(`Unknown argument: ${candidate}`);
    }
    increment = candidate;
  }

  return {
    increment,
    // Honor explicit flag, otherwise detect common CI environment variables.
    ci: Boolean(parsed.values.ci) || detectCIEnv(),
    preRelease: Boolean(parsed.values["pre-release"]),
    dryRun: Boolean(parsed.values["dry-run"]),
    monorepo: Boolean(parsed.values.monorepo),
    cwd: parsed.values.cwd ? path.resolve(parsed.values.cwd) : process.cwd(),
    packages: parsed.values.packages
      ? parsed.values.packages
          .split(",")
          .map((name) => name.trim())
          .filter(Boolean)
      : undefined,
    help: Boolean(parsed.values.help),
  };
}
