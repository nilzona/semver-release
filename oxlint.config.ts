import { esm, vitest } from "@qlik/oxlint-config";
import { defineConfig } from "oxlint";

export default defineConfig({
  extends: [esm, vitest],
  ignorePatterns: ["**/.turbo", "**/__test__/fixtures", "**/dist/**"],
  rules: {
    // Match old ESLint behavior: require extensions except for TS/JSX (bundled)
    "import/extensions": ["error", "ignorePackages", { ts: "never", mts: "never", tsx: "never", jsx: "never" }],
  },
});
