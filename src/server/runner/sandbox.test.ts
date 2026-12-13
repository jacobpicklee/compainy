import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { extraPathProblem, gitFolder, sandboxFor } from "./sandbox.ts";

let base: string;
let home: string;
let cwd: string;
const git = (...args: string[]) => Bun.spawnSync(["git", "-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd: join(base, "repo") });

beforeAll(() => {
  base = realpathSync(mkdtempSync(join(tmpdir(), "sandbox-")));
  home = join(base, "home");
  cwd = join(home, ".compainy/worktrees/c/card-1");
  for (const folder of ["repo", "home/.ssh", "home/Assets", "home/.cargo/bin", "home/.cargo/registry", "home/Library/Keychains"]) {
    mkdirSync(join(base, folder), { recursive: true });
  }
  git("init", "-q");
  git("commit", "-q", "--allow-empty", "-m", "first");
  git("worktree", "add", "-q", cwd);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

test("finds the repo's .git folder from a worktree", () => {
  expect(gitFolder(cwd)).toBe(join(base, "repo/.git"));
  expect(gitFolder(join(base, "repo"))).toBe(join(base, "repo/.git"));
  expect(gitFolder(home)).toBeNull();
});

test("closes the home folder, opens the worktree, and keeps git read-only", () => {
  const sandbox = sandboxFor({ cwd, allowedDomains: ["a.com"], readPaths: [], writePaths: [] }, { cache: "/c", temp: "/t", guard: "/g" }, home);
  expect(sandbox).toMatchObject({
    enabled: true, failIfUnavailable: true, allowUnsandboxedCommands: false,
    network: { allowedDomains: ["a.com"], strictAllowlist: true, allowAllUnixSockets: false, allowLocalBinding: false },
  });
  expect(sandbox.filesystem?.denyRead).toContain(home);
  expect(sandbox.filesystem?.allowRead).toContain(cwd);
  expect(sandbox.filesystem?.allowWrite).toEqual(["/c"]);
  expect(sandbox.filesystem?.denyWrite).toContain(join(cwd, ".git"));
  expect(sandbox.filesystem?.denyWrite).toContain(join(base, "repo/.git"));
});

test("extra paths keep their credentials closed", () => {
  const registry = join(home, ".cargo/registry");
  const { filesystem } = sandboxFor({ cwd, allowedDomains: [], readPaths: [registry], writePaths: [] }, { cache: "/c", temp: "/t", guard: "/g" }, home);
  expect(filesystem?.allowRead).toContain(registry);
  expect(filesystem?.allowWrite).not.toContain(registry);
  expect(filesystem?.denyRead).toContain(join(registry, "credentials.toml"));
  expect(filesystem?.denyRead).toContain(join(registry, "**/.npmrc"));
});

test("the data folder is closed wherever COMPAINY_HOME puts it", () => {
  const before = process.env.COMPAINY_HOME;
  const data = join(base, "data");
  const own = join(data, "worktrees/a/task");
  mkdirSync(own, { recursive: true });
  process.env.COMPAINY_HOME = data;
  try {
    const request = { cwd: own, allowedDomains: [], readPaths: [], writePaths: [] };
    const { filesystem } = sandboxFor(request, { cache: "/c", temp: "/t", guard: "/g" }, home);
    expect(filesystem?.denyRead).toContain(data);
    expect(filesystem?.allowRead).toContain(own);
    for (const path of [data, join(data, "worktrees"), join(data, "worktrees/b")]) {
      expect(extraPathProblem({ cwd: own, readPaths: [path], writePaths: [] }, "", home)).toBeString();
    }
  } finally {
    if (before === undefined) delete process.env.COMPAINY_HOME;
    else process.env.COMPAINY_HOME = before;
  }
});

test("refuses extra paths that would open too much", () => {
  const problem = (readPaths: string[], writePaths: string[] = []) =>
    extraPathProblem({ cwd, readPaths, writePaths }, join(home, ".cargo/bin"), home);
  expect(problem([join(home, "Assets")], [join(home, ".cargo/registry")])).toBeNull();
  for (const path of [home, "/", base, join(home, ".compainy"), join(home, ".ssh"), join(home, "Library"), "Assets", "/private/tmp"]) {
    expect(problem([path])).toBeString();
  }
  for (const path of [join(home, ".cargo"), join(home, ".cargo/bin")]) {
    expect(problem([], [path])).toBeString();
  }
});
