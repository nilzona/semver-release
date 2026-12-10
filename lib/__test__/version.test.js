import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  bumpVersion,
  getCurrentVersion,
  readPackageVersion,
  updateInternalDependencies,
  writePackageVersion,
} from "../version.js";

const tempDirs = [];

function createTempPackageJson(version) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-version-"));
  tempDirs.push(cwd);
  fs.writeFileSync(path.join(cwd, "package.json"), JSON.stringify({ name: "x", version }, null, 2), "utf8");
  return cwd;
}

function createTempPackageJsonWith(pkg) {
  const cwd = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-deps-"));
  tempDirs.push(cwd);
  fs.writeFileSync(path.join(cwd, "package.json"), `${JSON.stringify(pkg, null, 2)}\n`, "utf8");
  return cwd;
}

function readPackageJson(cwd) {
  return JSON.parse(fs.readFileSync(path.join(cwd, "package.json"), "utf8"));
}

afterEach(() => {
  for (const dir of tempDirs.splice(0, tempDirs.length)) {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe("lib/version", () => {
  describe("bumpVersion", () => {
    it("bumps major", () => {
      expect(bumpVersion("1.2.3", "major")).toBe("2.0.0");
    });

    it("bumps minor", () => {
      expect(bumpVersion("1.2.3", "minor")).toBe("1.3.0");
    });

    it("bumps patch", () => {
      expect(bumpVersion("1.2.3", "patch")).toBe("1.2.4");
    });

    it("throws on invalid increment", () => {
      expect(() => bumpVersion("1.2.3", "invalid")).toThrow("Invalid increment");
    });
  });

  it("reads and writes package version", () => {
    const cwd = createTempPackageJson("1.0.0");

    expect(readPackageVersion(cwd)).toBe("1.0.0");

    writePackageVersion("1.1.0", cwd);
    expect(readPackageVersion(cwd)).toBe("1.1.0");
  });

  it("gets current version from latest tag when provided", () => {
    const cwd = createTempPackageJson("1.0.0");
    expect(getCurrentVersion("v2.3.4", cwd)).toBe("2.3.4");
  });

  it("falls back to package.json when tag is not provided", () => {
    const cwd = createTempPackageJson("3.0.1");
    expect(getCurrentVersion(null, cwd)).toBe("3.0.1");
  });

  it("throws on invalid tag version", () => {
    const cwd = createTempPackageJson("1.0.0");
    expect(() => getCurrentVersion("v1.2", cwd)).toThrow("Invalid semantic version");
  });

  describe("updateInternalDependencies", () => {
    it("leaves symbolic workspace ranges untouched", () => {
      const cwd = createTempPackageJsonWith({
        name: "a",
        version: "1.0.0",
        dependencies: {
          "@org/b": "workspace:^",
          "@org/c": "workspace:*",
          "@org/d": "workspace:~",
        },
      });

      const changed = updateInternalDependencies({ "@org/b": "2.0.0", "@org/c": "3.0.0", "@org/d": "4.0.0" }, cwd);

      expect(changed).toBe(false);
      expect(readPackageJson(cwd).dependencies).toEqual({
        "@org/b": "workspace:^",
        "@org/c": "workspace:*",
        "@org/d": "workspace:~",
      });
    });

    it("updates pinned workspace ranges while keeping the protocol and operator", () => {
      const cwd = createTempPackageJsonWith({
        name: "a",
        version: "1.0.0",
        dependencies: {
          "@org/b": "workspace:1.0.0",
          "@org/c": "workspace:^1.0.0",
        },
      });

      const changed = updateInternalDependencies({ "@org/b": "1.1.0", "@org/c": "1.1.0" }, cwd);

      expect(changed).toBe(true);
      expect(readPackageJson(cwd).dependencies).toEqual({
        "@org/b": "workspace:1.1.0",
        "@org/c": "workspace:^1.1.0",
      });
    });

    it("updates plain semver ranges across all dependency fields, preserving the operator", () => {
      const cwd = createTempPackageJsonWith({
        name: "a",
        version: "1.0.0",
        dependencies: { "@org/b": "^1.0.0" },
        peerDependencies: { "@org/c": "~2.0.0" },
        optionalDependencies: { "@org/d": "3.0.0" },
        devDependencies: { "@org/e": "^4.0.0" },
      });

      const changed = updateInternalDependencies(
        { "@org/b": "1.5.0", "@org/c": "2.5.0", "@org/d": "3.5.0", "@org/e": "4.5.0" },
        cwd,
      );

      expect(changed).toBe(true);
      const pkg = readPackageJson(cwd);
      expect(pkg.dependencies["@org/b"]).toBe("^1.5.0");
      expect(pkg.peerDependencies["@org/c"]).toBe("~2.5.0");
      expect(pkg.optionalDependencies["@org/d"]).toBe("3.5.0");
      expect(pkg.devDependencies["@org/e"]).toBe("^4.5.0");
    });

    it("ignores dependencies not part of the release and non-semver ranges", () => {
      const cwd = createTempPackageJsonWith({
        name: "a",
        version: "1.0.0",
        dependencies: {
          "@org/b": "^1.0.0",
          "@org/external": "^9.0.0",
          "@org/tagged": "latest",
        },
      });

      const changed = updateInternalDependencies({ "@org/b": "1.5.0", "@org/tagged": "5.0.0" }, cwd);

      expect(changed).toBe(true);
      const pkg = readPackageJson(cwd);
      expect(pkg.dependencies["@org/b"]).toBe("^1.5.0");
      expect(pkg.dependencies["@org/external"]).toBe("^9.0.0");
      expect(pkg.dependencies["@org/tagged"]).toBe("latest");
    });
  });
});
