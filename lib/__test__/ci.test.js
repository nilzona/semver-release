import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { CI_ENV_VARS, detectCIEnv } from "../ci.js";

const ORIGINAL_ENV = { ...process.env };

beforeEach(() => {
  // Reset env to a clean state before each test
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, ORIGINAL_ENV);
});

afterEach(() => {
  // Restore original env after each test
  for (const k of Object.keys(process.env)) delete process.env[k];
  Object.assign(process.env, ORIGINAL_ENV);
});

describe("lib/ci", () => {
  it("returns false when no CI indicators are present", () => {
    // remove common CI vars
    delete process.env.CI;
    delete process.env.GITHUB_ACTIONS;
    delete process.env.GITLAB_CI;
    delete process.env.TRAVIS;
    delete process.env.CIRCLECI;
    delete process.env.BUILDKITE;
    delete process.env.BITBUCKET_BUILD_NUMBER;
    delete process.env.AZURE_HTTP_USER_AGENT;

    expect(detectCIEnv()).toBe(false);
  });

  it("returns true when CI is set to a truthy value", () => {
    process.env.CI = "true";
    expect(detectCIEnv()).toBe(true);
  });

  it("returns true for other common CI vars", () => {
    process.env.GITHUB_ACTIONS = "true";
    expect(detectCIEnv()).toBe(true);

    process.env.GITHUB_ACTIONS = undefined;
    process.env.BITBUCKET_BUILD_NUMBER = "123";
    expect(detectCIEnv()).toBe(true);
  });

  it("treats explicit string 'false' as non-CI", () => {
    process.env.CI = "false";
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
