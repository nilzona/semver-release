import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vitest";

const answers = vi.hoisted(() => /** @type {string[]} */ ([]));

vi.mock("node:readline/promises", () => ({
  createInterface: () => ({
    question: async () => answers.shift() ?? "",
    close: () => {},
  }),
}));

const { release } = await import("../../index.js");

const tempDirs = [];

afterEach(() => {
  vi.restoreAllMocks();
  answers.length = 0;
  for (const dir of tempDirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("monorepo interactive increment edit", () => {
  it("skips a package version a maintenance branch already tagged, like the initial suggestion", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "semver-release-edit-"));
    tempDirs.push(root);
    const dir = path.join(root, "work");
    fs.mkdirSync(dir);
    const git = (...args) =>
      execFileSync("git", args, { cwd: dir, encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] });
    execFileSync("git", ["init", "--bare", "--quiet", path.join(root, "remote.git")]);
    git("init", "--quiet", "--initial-branch=main");
    git("config", "user.email", "test@example.com");
    git("config", "user.name", "Test User");
    git("config", "commit.gpgsign", "false");
    git("config", "tag.gpgSign", "false");
    const files = {
      "package.json": JSON.stringify({ name: "root", version: "0.0.0" }),
      "pnpm-workspace.yaml": "packages:\n  - packages/*\n",
      "packages/pkg/package.json": JSON.stringify({ name: "@scope/pkg", version: "1.0.0" }),
    };
    for (const [file, contents] of Object.entries(files)) {
      fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
      fs.writeFileSync(path.join(dir, file), contents);
    }
    git("add", ".");
    git("commit", "--quiet", "-m", "chore: initial");
    git("remote", "add", "origin", path.join(root, "remote.git"));
    git("push", "--quiet", "-u", "origin", "main");
    git("tag", "@scope/pkg@1.0.0");
    git("checkout", "--quiet", "-b", "release/1.0.x");
    git("commit", "--quiet", "--allow-empty", "-m", "fix: hotfix");
    git("tag", "@scope/pkg@1.0.1");
    git("checkout", "--quiet", "main");
    git("commit", "--quiet", "--allow-empty", "-m", "fix(pkg): on main");

    const originalTTY = [process.stdin.isTTY, process.stdout.isTTY];
    process.stdin.isTTY = true;
    process.stdout.isTTY = true;
    onTestFinished(() => {
      [process.stdin.isTTY, process.stdout.isTTY] = originalTTY;
    });
    const info = vi.spyOn(console, "info").mockImplementation(() => {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // edit → package 1 → "patch" → confirm
    answers.push("edit", "1", "patch", "y");

    await release({ cwd: dir, dryRun: true, monorepo: true });

    expect(info.mock.calls.flat().join("\n")).toContain("  - @scope/pkg@1.0.2");
  });
});
