import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getWorkspacePackages } from "../workspace.js";

const temporaryDirectories = [];

function writePackage(root, directory, manifest) {
  const packageDirectory = path.join(root, "packages", directory);
  fs.mkdirSync(packageDirectory, { recursive: true });
  fs.writeFileSync(path.join(packageDirectory, "package.json"), JSON.stringify(manifest));
}

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    fs.rmSync(directory, { recursive: true, force: true });
  }
});

describe("getWorkspacePackages", () => {
  it("discovers runtime workspace dependencies but ignores dev-only dependencies", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-workspace-"));
    temporaryDirectories.push(root);
    writePackage(root, "pkg-a", {
      name: "@org/pkg-a",
      version: "1.0.0",
      dependencies: { "@org/pkg-b": "workspace:^" },
    });
    writePackage(root, "pkg-b", {
      name: "@org/pkg-b",
      version: "2.0.0",
    });
    writePackage(root, "pkg-dev-only", {
      name: "@org/pkg-dev-only",
      version: "3.0.0",
      devDependencies: { "@org/pkg-b": "workspace:^" },
    });

    const packages = getWorkspacePackages(root, ["packages/*"]);

    expect(packages.find(({ name }) => name === "@org/pkg-a")?.internalDependencies).toEqual(["@org/pkg-b"]);
    expect(packages.find(({ name }) => name === "@org/pkg-dev-only")?.internalDependencies).toEqual([]);
  });
});
