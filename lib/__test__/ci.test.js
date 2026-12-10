import { afterEach, describe, expect, it, vi } from "vitest";
import { CI_ENV_VARS, detectCIEnv } from "../ci.js";

afterEach(() => vi.unstubAllEnvs());

describe("lib/ci", () => {
  function clearCIEnv() {
    for (const key of CI_ENV_VARS) vi.stubEnv(key, undefined);
  }

  it("returns false when no CI indicators are present", () => {
    clearCIEnv();
    expect(detectCIEnv()).toBe(false);
  });

  it("returns true when CI is set to a truthy value", () => {
    clearCIEnv();
    vi.stubEnv("CI", "true");
    expect(detectCIEnv()).toBe(true);
  });

  it("returns true for other common CI vars", () => {
    clearCIEnv();
    vi.stubEnv("GITHUB_ACTIONS", "true");
    expect(detectCIEnv()).toBe(true);

    vi.stubEnv("GITHUB_ACTIONS", undefined);
    vi.stubEnv("BITBUCKET_BUILD_NUMBER", "123");
    expect(detectCIEnv()).toBe(true);
  });

  it("treats explicit string 'false' as non-CI", () => {
    clearCIEnv();
    vi.stubEnv("CI", "false");
    expect(detectCIEnv()).toBe(false);
  });

  it("(CI-only) asserts detectCIEnv() when running in CI", () => {
    const runningInCI = CI_ENV_VARS.some((k) => {
      const v = process.env[k];
      return v !== undefined && v !== "false" && String(v).trim() !== "";
    });

    if (!runningInCI) {
      // Not running in CI locally — skip assertion to avoid false failures.
      // This test will be meaningful on CI platforms where one of the indicators is set.
      console.info("Skipping CI-only assertion: no CI indicators present in environment");
      return;
    }

    expect(detectCIEnv()).toBe(true);
  });
});
