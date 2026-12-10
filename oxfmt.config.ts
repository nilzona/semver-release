import config from "@qlik/oxfmt-config";
import { defineConfig } from "oxfmt";

export default defineConfig({
  ...config,
  // sortImports: true,
  // jsdoc: {
  //   commentLineStrategy: "keep",
  // },
  ignorePatterns: [
    "pnpm-lock.yaml",
    "pnpm-workspace.yaml",
    "CHANGELOG.md",
    "test-results",
    ".turbo",
    ".changeset",
    "dist",
    "*.ejs",
    "*.svg",
  ],
});
