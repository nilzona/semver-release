export const CI_ENV_VARS = [
  "CI",
  "GITHUB_ACTIONS",
  "GITLAB_CI",
  "TRAVIS",
  "CIRCLECI",
  "BUILDKITE",
  "BITBUCKET_BUILD_NUMBER",
  "AZURE_HTTP_USER_AGENT",
];

/**
 * Detect if running in a CI environment by checking common CI environment variables.
 * Returns true for well-known CI indicators.
 * Kept minimal and dependency-free so it can be used at runtime in multiple entrypoints.
 * @returns {boolean}
 */
export function detectCIEnv() {
  // If the generic `CI` variable is explicitly set to the string "false",
  // treat that as an explicit opt-out even if other CI-specific variables exist.
  const ciVal = process.env.CI;
  if (ciVal !== undefined) {
    const normalized = String(ciVal).trim().toLowerCase();
    if (normalized === "false") return false;
    if (normalized !== "") return true;
  }

  return CI_ENV_VARS.some((k) => {
    const v = process.env[k];
    return v !== undefined && String(v).trim() !== "" && String(v).trim().toLowerCase() !== "false";
  });
}
