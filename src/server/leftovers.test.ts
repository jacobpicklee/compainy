import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { lstat, mkdir, readdir, rename, rm, symlink, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CleaningRule } from "../shared/types.ts";
import { makeRepo, ownerGit, tempFolder } from "./engine/testing.ts";
import { checkRules, lookAround } from "./leftovers.ts";

setDefaultTimeout(40_000);

const DAY = 24 * 3_600_000;
let root: string;
let repo: string;
beforeEach(async () => {
  root = tempFolder();
  repo = await makeRepo(join(root, "repo"));
  await commit(".gitignore", "target/\nnode_modules/\n*.log\n");
});
afterEach(() => rm(root, { recursive: true }));

const commit = async (path: string, text: string) => {
  await Bun.write(join(repo, path), text);
  await ownerGit(repo, "add", "--force", path);
  await ownerGit(repo, "commit", "--quiet", "-m", path);
};
/** Sets when something and all in it last changed. */
async function age(path: string, days: number): Promise<void> {
  const stat = await lstat(join(repo, path));
  if (stat.isDirectory()) for (const name of await readdir(join(repo, path))) await age(`${path}/${name}`, days);
  const at = new Date(Date.now() - days * DAY);
  if (!stat.isSymbolicLink()) await utimes(join(repo, path), at, at);
}
/** Puts a file of some KB there, inside the folder `path` unless it's named, and makes all of it old. */
async function old(path: string, { file = "out.bin", days = 30, kb = 4 } = {}) {
  const at = join(repo, path, file);
  await mkdir(dirname(at), { recursive: true });
  await Bun.write(at, "x".repeat(kb * 1024));
  await age(path, days);
}
const rule = (path: string, more: Partial<CleaningRule> = {}): CleaningRule => ({ path, keep: 0, days: 7, overGb: null, ...more });
const look = (...rules: CleaningRule[]) => lookAround({ repoPath: repo, branch: "main", rules, now: Date.now() }, true);
const going = async (...rules: CleaningRule[]) => (await look(...rules)).going.map(({ path }) => path).sort();
const staying = async (...rules: CleaningRule[]) => {
  const { going, staying } = await look(...rules);
  expect(going).toEqual([]);
  return Object.fromEntries(staying.map(({ path, why }) => [path, why]));
};
const refused = (path: string, more?: Partial<CleaningRule>) => checkRules([rule(path, more)], repo).then(() => null, ({ message, status }) => (expect(status).toBe(400), message as string));

// ---- Saving a rule -------------------------------------------------------------

test("a rule may only name something inside the repository, with one star at most in its last part", async () => {
  for (const path of ["target/debug", "target/content/*", "target/content/a*b*", "target", "node_modules", "target/not-there-yet", "target/a+(b)[c]?"]) expect([path, await refused(path)]).toEqual([path, null]);
  for (const path of ["/target", "../target", "target/../src", "target/..", "~/target", "~", "target//a", "target/", "./target", "target/./a", "", "."]) {
    expect(await refused(path)).toContain("must be inside the repository");
  }
  expect(await refused("*")).toContain("top of the repository");
  expect(await refused("targ*")).toContain("top of the repository");
  expect(await refused("*/debug")).toContain("only in its last part");
  expect(await refused("target/*/debug")).toContain("only in its last part");
  for (const path of [".git", ".git/objects", "target/.GIT/x"]) expect(await refused(path)).toContain("a git repository");
  for (const path of ["target/Backups", "target/backups/*", "target/live.sqlite", "target/*.db", "target/.env", "target/.env.local"]) expect(await refused(path)).toContain("never thrown away");
  expect(await refused("target", { keep: -1 })).toContain("to keep");
  expect(await refused("target", { keep: 1.5 })).toContain("to keep");
  expect(await refused("target", { days: -1 })).toContain("number of days");
  expect(await refused("target", { overGb: -1 })).toContain("number of GB");
});

test("a rule is refused for what git tracks or doesn't ignore, and for symlinks and other repositories", async () => {
  await commit("src/main.ts", "1");
  expect(await refused("src")).toContain("git tracks");
  expect(await refused("notes")).toContain("isn't ignored by git");
  await commit("target/kept/file", "1");
  expect(await refused("target")).toContain("git tracks");
  expect(await refused("target/kept")).toContain("git tracks");
  // The disk doesn't tell these apart, and git's index does.
  expect(await refused("Target/kept")).toContain('spelled "target"');
  await ownerGit(repo, "mv", "src", "ignored.log");
  expect(await refused("IGNORED.log")).toContain('spelled "ignored.log"');

  await mkdir(join(root, "elsewhere/a"), { recursive: true });
  await symlink(join(root, "elsewhere"), join(repo, "target/link"));
  for (const path of ["target/link", "target/link/a", "target/link/*"]) expect(await refused(path)).toContain("target/link is a symlink");
  await ownerGit(root, "init", "--quiet", join(repo, "node_modules/lib"));
  expect(await refused("node_modules/lib/dist")).toContain("repository of its own");
});

// ---- What stays ----------------------------------------------------------------

test("only what matches is thrown away, and a star stands for any characters but a slash", async () => {
  for (const name of ["a1", "a.1", "ab", "b1", "deep/a1", "(a)[1]"]) await old(`target/x/${name}`);
  expect(await going(rule("target/x/a*"))).toEqual(["target/x/a.1", "target/x/a1", "target/x/ab"]);
  expect(await going(rule("target/x/a.*"))).toEqual(["target/x/a.1"]);
  expect(await going(rule("target/x/*a*1*"))).toEqual(["target/x/(a)[1]", "target/x/a.1", "target/x/a1"]);
  expect(await going(rule("target/x/(a)[1]"))).toEqual(["target/x/(a)[1]"]);
  expect(await going(rule("target/x/[a]1"), rule("target/x/a+"), rule("target/nope/*"), rule("target/nope"))).toEqual([]);
  // Rules are checked again here, however they got in.
  expect(await going(rule("*"), rule("../repo/target"), rule("target/../target"), rule("target/"))).toEqual([]);
});

test("a symlink stays, and nothing behind one is touched", async () => {
  await mkdir(join(root, "elsewhere/a"), { recursive: true });
  await old("target/x/real");
  await symlink(join(root, "elsewhere"), join(repo, "target/x/link"));
  const later = (rules: CleaningRule[]) => lookAround({ repoPath: repo, branch: "main", rules, now: Date.now() + 30 * DAY }, true);
  const all = await later([rule("target/x/*"), rule("target/x/link"), rule("target/x/link/a"), rule("target/x/link/*")]);
  expect(all.going.map(({ path }) => path)).toEqual(["target/x/real"]);
  expect(all.staying).toMatchObject([{ path: "target/x/link" }]);
  // A link inside goes along as a link, and isn't followed for its size or age.
  await symlink(join(root, "elsewhere"), join(repo, "target/x/real/link"));
  await Bun.write(join(root, "elsewhere/big"), "x".repeat(1_000_000));
  const [thing] = (await later([rule("target/x/real")])).going;
  expect(thing!.bytes).toBeLessThan(100_000);
  // The repository itself may be reached through one.
  await symlink(repo, join(root, "shortcut"));
  expect((await lookAround({ repoPath: join(root, "shortcut"), branch: "main", rules: [rule("target/x/*")], now: Date.now() + 30 * DAY }, false)).going).toHaveLength(1);
});

test("what git tracks or no longer ignores stays", async () => {
  await old("target/plain");
  await commit("target/b/deep/file", "1");
  await age("target/b", 30);
  expect(await going(rule("target/*"))).toEqual(["target/plain"]);
  expect((await look(rule("target/*"))).staying).toMatchObject([{ path: "target/b", why: "Git tracks files in it." }]);
  await age("target", 30);
  expect(await staying(rule("target"))).toEqual({ target: "Git tracks files in it." });
  // Also when only the index spells it differently.
  await rename(join(repo, "target/b"), join(repo, "target/tmp"));
  await rename(join(repo, "target/tmp"), join(repo, "target/B"));
  expect(await staying(rule("target/B"))).toEqual({ "target/B": "Git tracks files in it." });
  await commit(".gitignore", "node_modules/\n");
  expect(await staying(rule("target/plain"))).toEqual({ "target/plain": "Git doesn't ignore it." });
});

test("what is or holds a backup, a database, secrets or a repository stays, however deep it is", async () => {
  for (const name of ["Backup-1", "live.sqlite", "live.SQLITE3-wal", "x.db", "x.db-shm", "x.dump", "x.sql", "x.sql.gz", ".env", ".env.production", ".git"]) {
    await old("target/x", { file: `a/b/${name}` });
    expect((await staying(rule("target/x")))["target/x"]).toContain(`It holds what looks like`);
    if (name !== ".git") expect((await staying(rule("target/x/a/b/*")))[`target/x/a/b/${name}`]).toContain("It looks like");
    expect(Object.keys(await staying(rule("target/x/a/b/*"))).length).toBe(1);
    await rm(join(repo, "target/x"), { recursive: true });
  }
  await old("target/x", { file: "a/database.rs" });
  await old("target/x", { file: "environment" });
  expect(await going(rule("target/x"))).toEqual(["target/x"]);
});

test("what a tracked file names stays, if it was found with a star, and Markdown doesn't count", async () => {
  for (const name of ["d56e", "aaaa", "bbbb", "cccc"]) await old(`target/content/${name}`);
  await commit("content.lock", "version = target/content/D56E\n");
  await commit("docs/old.MD", "We had aaaa once.\n");
  const { going: gone, staying: stays } = await look(rule("target/content/*"));
  expect(gone.map(({ path }) => path).sort()).toEqual(["target/content/aaaa", "target/content/bbbb", "target/content/cccc"]);
  expect(stays).toMatchObject([{ path: "target/content/d56e", why: "content.lock names it." }]);
  // Not together with the folder it's in either, but by its own name.
  await age("target", 30);
  expect((await look(rule("target/content/*"), rule("target"))).staying.map(({ path }) => path)).toEqual(["target/content/d56e", "target"]);
  expect(await going(rule("target/content/d56e"))).toEqual(["target/content/d56e"]);

  // What counts is the branch that is live, and also what is checked out.
  await ownerGit(repo, "checkout", "--quiet", "-b", "mine");
  await commit("content.lock", "version = bbbb\n");
  await Bun.write(join(repo, "content.lock"), "version = cccc\n");
  expect(await going(rule("target/content/*"))).toEqual(["target/content/aaaa", "target/content/bbbb"]);
});

test("what changed in the last two hours stays, and is nothing to tell", async () => {
  await old("target/x", { days: 1 / 24 });
  expect(await staying(rule("target/x", { days: 0 }))).toEqual({});
  await age("target/x", 3 / 24);
  expect(await going(rule("target/x", { days: 0 }))).toEqual(["target/x"]);
  // The newest thing inside decides.
  await old("target/x", { file: "a/b/c" });
  await age("target/x/a/b/c", 1);
  expect(await going(rule("target/x"))).toEqual([]);
  const at = (await look(rule("target/x", { days: 0 }))).going[0]!.changedAt;
  expect(Math.abs(Date.now() - DAY - at)).toBeLessThan(60_000);
});

// ---- How much goes -------------------------------------------------------------

test("the newest ones stay, whether or not the others are old enough", async () => {
  for (const [name, days] of [["aaaa", 1], ["bbbb", 10], ["cccc", 20], ["dddd", 30]] as const) await old(`target/x/${name}`, { days });
  await Bun.write(join(repo, "target/x/.DS_Store"), "");
  expect(await going(rule("target/x/*", { keep: 2 }))).toEqual(["target/x/cccc", "target/x/dddd"]);
  expect(await going(rule("target/x/*", { keep: 1, days: 15 }))).toEqual(["target/x/cccc", "target/x/dddd"]);
  expect(await going(rule("target/x/*", { keep: 4 }))).toEqual([]);
  expect(await going(rule("target/x/dddd", { keep: 1 }))).toEqual([]);
});

test("a limit in GB is for the whole top folder, and counts what earlier rules throw away", async () => {
  await old("target/a", { kb: 1000 });
  await old("target/b", { kb: 1000 });
  await old("target/c", { kb: 1000 });
  const over = (mb: number) => ({ overGb: mb / 1000 });
  expect(await going(rule("target/a", over(3.5)))).toEqual([]);
  expect(await going(rule("target/a", over(2.5)))).toEqual(["target/a"]);
  expect(await going(rule("target/a", over(2.5)), rule("target/b", over(2.5)))).toEqual(["target/a"]);
  expect(await going(rule("target/a", over(2.5)), rule("target/b", over(1.5)), rule("target/c", over(1.5)))).toEqual(["target/a", "target/b"]);
});

test("a file with two names counts once", async () => {
  await old("target/a", { kb: 1000 });
  const child = Bun.spawn(["ln", "out.bin", "twin.bin"], { cwd: join(repo, "target/a") });
  expect(await child.exited).toBe(0);
  const { going: [thing] } = await lookAround({ repoPath: repo, branch: "main", rules: [rule("target/a")], now: Date.now() + 30 * DAY }, false);
  expect(thing!.bytes).toBeGreaterThan(1_000_000);
  expect(thing!.bytes).toBeLessThan(1_500_000);
});

test("rules that overlap count nothing twice", async () => {
  await old("target/x/aaaa", { kb: 1000 });
  await old("target/x/bbbb", { kb: 1000 });
  const twice = await look(rule("target/x/aaaa"), rule("target/x/*"), rule("target/x/aaaa"));
  expect(twice.going.map(({ path }) => path).sort()).toEqual(["target/x/aaaa", "target/x/bbbb"]);
  await age("target/x", 30);
  for (const rules of [[rule("target/x/aaaa"), rule("target/x")], [rule("target/x"), rule("target/x/aaaa")]]) {
    const { going } = await look(...rules);
    expect(going.map(({ path }) => path)).toEqual(["target/x"]);
    expect(going[0]!.bytes).toBeGreaterThan(2_000_000);
    expect(going[0]!.bytes).toBeLessThan(2_500_000);
  }
});

test("what's big and old and on no list is found one level down, unless it could never go", async () => {
  await old("target/release", { kb: 520_000 });
  // Clones take no space, but count.
  const copy = async (to: string, days = 30) => {
    await mkdir(dirname(join(repo, to)), { recursive: true });
    expect(await Bun.spawn(["cp", "-c", "-R", "target/release", to], { cwd: repo }).exited).toBe(0);
    await age(to, days);
  };
  const found = async (...rules: CleaningRule[]) => (await look(...rules)).found.map(({ path }) => path).sort();
  await age("target", 30);
  expect(await found()).toEqual(["target"]);
  await old("target/small");
  await copy("target/new", 10);
  await copy("target/backups");
  await copy("target/with-env");
  await Bun.write(join(repo, "target/with-env/.env"), "");
  await age("target/with-env", 30);
  await copy("target/ruled/a");
  await age("target/ruled", 30);
  await copy("node_modules");
  await copy("loose"); // Git doesn't ignore it.
  expect(await found(rule("target/ruled/*"))).toEqual(["node_modules", "target/release"]);
  expect(await found(rule("target/release/out.bin"), rule("node_modules"))).toEqual(["target/ruled"]);
});
