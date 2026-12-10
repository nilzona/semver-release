import { describe, expect, it } from "vitest";
import { parseArgs } from "../cli.js";

describe("semver-release CLI", () => {
  it("uses single-package mode by default", () => {
    expect(parseArgs([]).monorepo).toBe(false);
  });

  it.each(["--monorepo", "-m"])("enables monorepo mode with %s", (flag) => {
    expect(parseArgs([flag]).monorepo).toBe(true);
  });

  it("parses per-package increment selectors", () => {
    expect(parseArgs(["--packages", "name-a:minor,name-b:patch"]).packages).toEqual(["name-a:minor", "name-b:patch"]);
  });
});
