import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { checkFile, checkPath, checkPattern, displayPath } from "./paths.ts";

let base: string;
let cwd: string;
let shared: string;

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "paths-")));
  cwd = join(base, "work");
  shared = join(base, "shared");
  for (const folder of ["work/src", "work/app/.git", "outside", "shared", "work-evil"]) {
    mkdirSync(join(base, folder), { recursive: true });
  }
  for (const file of ["work/src/app.ts", "work/.git", "outside/secret.txt", "shared/a.png", "shared/.npmrc", "shared/credentials.toml"]) {
    writeFileSync(join(base, file), "x");
  }
  symlinkSync(join(base, "outside"), join(cwd, "folder-link"));
  symlinkSync("../outside/secret.txt", join(cwd, "file-link"));
  symlinkSync(join(base, "outside/new.txt"), join(cwd, "dangling"));
  symlinkSync("loop-b", join(cwd, "loop-a"));
  symlinkSync("loop-a", join(cwd, "loop-b"));
  symlinkSync("src/app.ts", join(cwd, "good-link"));
  symlinkSync(".git", join(cwd, "git-link"));
  symlinkSync(join(shared, ".npmrc"), join(shared, "innocent"));
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

describe("checkPath", () => {
  const allowed: [string, string][] = [
    ["src/app.ts", "src/app.ts"],
    ["./src/../src/app.ts", "src/app.ts"],
    [".", ""],
    ["good-link", "src/app.ts"],
    ["not/there/yet.ts", "not/there/yet.ts"],
    [".gitignore", ".gitignore"],
    // The shell would leave the folder here. The tool is given the path we worked out.
    ["folder-link/../outside/secret.txt", "outside/secret.txt"],
  ];
  test.each(allowed)("allows %s", (input, real) => {
    expect(checkPath(cwd, input)).toEqual({ ok: true, path: join(cwd, real) });
  });

  test("allows an absolute path inside", () => {
    expect(checkPath(cwd, join(cwd, "src/new.ts")).ok).toBe(true);
  });

  test.each([
    "..", "../outside/secret.txt", "src/../../outside/secret.txt", "/etc/passwd", "~", "~/.ssh/id_rsa",
    "folder-link/secret.txt", "folder-link/new.txt", "folder-link", "file-link", "dangling", "loop-a",
    "../work-evil/x", "", "a\0b",
    ".git", ".GIT", ".git/config", "app/.git/hooks/pre-commit", "git-link", "src/.Git/x",
  ])("refuses %p", (input) => {
    expect(checkPath(cwd, input).ok).toBe(false);
  });

  test("refuses anything that is not text", () => {
    for (const input of [undefined, null, 1, ["src"]]) expect(checkPath(cwd, input).ok).toBe(false);
  });

  test("opens extra folders for reading, except credentials in them", () => {
    expect(checkPath(cwd, join(shared, "a.png")).ok).toBe(false);
    expect(checkPath(cwd, join(shared, "a.png"), [shared]).ok).toBe(true);
    for (const name of [".npmrc", "credentials.toml", "innocent", "../outside/secret.txt"]) {
      expect(checkPath(cwd, join(shared, name), [shared]).ok).toBe(false);
    }
    expect(checkPath(cwd, join(homedir(), ".ssh/config"), [homedir()]).ok).toBe(false);
  });
});

test("checkFile refuses a pipe, which could block forever", () => {
  Bun.spawnSync(["mkfifo", join(cwd, "pipe")]);
  expect(checkFile(cwd, "pipe").ok).toBe(false);
  expect(checkFile(cwd, "src/app.ts").ok).toBe(true);
});

test("checkPattern keeps patterns below the searched folder", () => {
  for (const pattern of ["**/*.ts", "src/*.{ts,tsx}", "*.gitignore", ".github/**", undefined]) {
    expect(checkPattern(pattern)).toBeNull();
  }
  for (const pattern of ["../*", "/etc/*", "~/x", "a/../../b", "{..,a}/x", ".git/*", "**/.git/config", "\\.git/x", 5]) {
    expect(checkPattern(pattern)).not.toBeNull();
  }
});

test("displayPath is relative, and says nothing about files outside", () => {
  expect(displayPath(cwd, "src/app.ts")).toBe("src/app.ts");
  expect(displayPath(cwd, join(cwd, "src/app.ts"))).toBe("src/app.ts");
  expect(displayPath(cwd, cwd)).toBe("the project folder");
  expect(displayPath(cwd, "/etc/passwd")).toBe("a file outside the project");
  expect(displayPath(cwd, undefined)).toBe("a file");
  expect(displayPath(cwd, `${"long/".repeat(40)}x.ts`)).toHaveLength(80);
});
