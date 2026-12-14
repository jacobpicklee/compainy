import { afterEach, beforeEach, expect, test } from "bun:test";
import { chmodSync, existsSync } from "node:fs";
import { copyFile, mkdir, readFile, rename, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { makeRepo, ownerGit, tempFolder } from "./engine/testing.ts";
import { openRepo, Repo } from "./git.ts";

let root: string, path: string, repo: Repo, tree: string;
const home = process.env.HOME;

beforeEach(async () => {
  root = tempFolder();
  path = await makeRepo(join(root, "repo"));
  repo = new Repo(path, join(root, "worktrees"));
  tree = join(root, "worktrees", "card-1");
  await repo.ensureWorktree(tree, "compainy/card-1", "main", false);
});
afterEach(async () => {
  process.env.HOME = home;
  await rm(root, { recursive: true, force: true });
});

const commit = (since = "") => repo.commitAll(tree, "Work", "Dev (compAIny)", { since });

test("commits without an identity, past hooks and commit signing", async () => {
  process.env.HOME = root; // no ~/.gitconfig here
  await ownerGit(path, "config", "commit.gpgSign", "true");
  await ownerGit(path, "config", "gpg.program", "/usr/bin/false");
  await ownerGit(path, "config", "user.useConfigOnly", "true");
  for (const hook of ["pre-commit", "commit-msg", "pre-merge-commit", "post-merge", "reference-transaction"]) {
    const file = join(path, ".git/hooks", hook);
    await writeFile(file, `#!/bin/sh\ntouch ${root}/hook-ran\nexit 1\n`);
    chmodSync(file, 0o755);
  }
  await writeFile(join(tree, "a.txt"), "a\n");
  await commit();
  expect(await repo.merge("main", "compainy/card-1", "Merge")).toEqual({ status: "merged" });
  expect(existsSync(join(path, "a.txt"))).toBe(true);
  expect(existsSync(join(root, "hook-ran"))).toBe(false);
});

test("the folder for pictures is never committed, however it is spelled, and doesn't count as a change", async () => {
  await mkdir(join(tree, "Compainy-Pictures"));
  await writeFile(join(tree, "Compainy-Pictures/a.png"), "x");
  await expect(commit(await repo.tip("compainy/card-1"))).rejects.toThrow("Nothing has changed");
  await mkdir(join(tree, "web/compainy-pictures"), { recursive: true });
  await writeFile(join(tree, "web/compainy-pictures/code.ts"), "x");
  const files = await repo.changedFiles("main", await commit());
  expect(files).toEqual(["web/compainy-pictures/code.ts"]);
});

test("refuses what shouldn't be committed, and accepts it once ignored", async () => {
  await expect(commit(await repo.tip("compainy/card-1"))).rejects.toThrow("Nothing has changed");
  const bad: [string, string, string][] = [
    ["web/node_modules/x/index.js", "x", "web/node_modules/"],
    [".env", "A=1", "secrets"],
    ["notes.md", `token: ghp_${"a".repeat(36)}`, "GitHub token"],
    ["out/CACHEDIR.TAG", "Signature: 8a477f597d28d172789f06886806bc55", "out/"],
    ["big.bin", "x".repeat(5 * 1024 * 1024 + 1), "5 MB"],
  ];
  for (const [file, text, message] of bad) {
    await Bun.write(join(tree, file), text);
    await expect(commit()).rejects.toThrow(message);
    await writeFile(join(tree, ".gitignore"), `${file.split("/")[0]}\n`);
    const before = await repo.tip("compainy/card-1");
    await commit();
    expect(await ownerGit(tree, "ls-files", file)).toBe("");
    expect(await repo.tip("compainy/card-1")).not.toBe(before);
    await rm(join(tree, file));
  }
  await writeFile(join(tree, ".gitignore"), "");
  await writeFile(join(tree, ".env.example"), "A=\n");
  await commit();
  await ownerGit(tree, "init", "--quiet", "nested");
  await writeFile(join(tree, "nested/x"), "x");
  await expect(commit()).rejects.toThrow("a .git inside nested");
});

test("an agent can't make the server run code by rewriting the worktree's .git file", async () => {
  const evil = join(tree, "evil");
  await ownerGit(root, "init", "--quiet", "--bare", evil);
  await writeFile(join(root, "run.sh"), `#!/bin/sh\ntouch ${root}/pwned\n`);
  chmodSync(join(root, "run.sh"), 0o755);
  await ownerGit(evil, "config", "filter.x.clean", join(root, "run.sh"));
  await writeFile(join(tree, ".gitattributes"), "*.txt filter=x\n");
  await writeFile(join(tree, ".git"), `gitdir: ${evil}\n`);
  await writeFile(join(tree, "a.txt"), "a\n");
  await commit();
  expect(existsSync(join(root, "pwned"))).toBe(false);
  expect(await ownerGit(path, "show", "compainy/card-1:a.txt")).toBe("a");
  await repo.removeWorktree(tree);
  expect(existsSync(tree)).toBe(false);
});

test("a .git moved into a tracked folder is refused, removed on discard, and none of its config ever runs", async () => {
  const script = join(root, "run.sh");
  await writeFile(script, `#!/bin/sh\necho "$0 $@" >> ${root}/ran\ncat\n`);
  chmodSync(script, 0o755);
  await Bun.write(join(tree, "lib/a.txt"), "a\n");
  await writeFile(join(tree, "lib/.gitattributes"), "*.txt filter=x diff=x merge=x\n");
  await commit();

  const poison = async () => {
    const bad = join(tree, "lib/.git");
    await ownerGit(root, "init", "--quiet", "made");
    await ownerGit(join(root, "made"), "commit", "--quiet", "--allow-empty", "-m", "x");
    const config = {
      "core.fsmonitor": script, "core.hooksPath": join(root, "hooks"), "core.pager": script, "core.sshCommand": script,
      "filter.x.clean": script, "filter.x.smudge": script, "filter.x.process": script, "filter.x.required": "true",
      "diff.x.textconv": script, "diff.x.command": script, "diff.external": script, "merge.x.driver": script,
      "alias.status": `!${script}`, "alias.diff": `!${script}`, "alias.x": `!${script}`, "credential.helper": script,
    };
    for (const [key, value] of Object.entries(config)) await ownerGit(root, "config", "--file", "made/.git/config", key, value);
    await rename(join(root, "made/.git"), bad);
    await rm(join(root, "made"), { recursive: true });
  };
  await mkdir(join(root, "hooks"));
  for (const hook of ["pre-commit", "post-checkout", "post-index-change", "reference-transaction", "post-merge"]) {
    await copyFile(script, join(root, "hooks", hook));
  }

  await poison();
  // It works as a trap: git run inside the folder does fall for it.
  await ownerGit(join(tree, "lib"), "status");
  expect(existsSync(join(root, "ran"))).toBe(true);
  await rm(join(root, "ran"));

  await writeFile(join(tree, "lib/a.txt"), "changed\n");
  await writeFile(join(tree, "lib/new.txt"), "new\n");
  await expect(commit()).rejects.toThrow("a .git inside lib");
  await expect(commit()).rejects.toThrow("$TMPDIR");
  expect(await repo.conflictedFiles(tree)).toEqual([]);
  await ownerGit(path, "commit", "--quiet", "--allow-empty", "-m", "main moves");
  await repo.startMerge(tree, "main"); // discards first
  expect(existsSync(join(tree, "lib/.git"))).toBe(false);

  await poison();
  await expect(commit()).rejects.toThrow("a .git inside lib");
  await rename(join(tree, "lib/.git"), join(root, "away"));
  await writeFile(join(tree, "lib/new.txt"), "new\n");
  const done = await commit();
  expect(await ownerGit(path, "show", `${done}:lib/new.txt`)).toBe("new");

  await poison();
  expect((await repo.diff(await repo.tip("main"), done, 10_000)).patch).toContain("lib/new.txt");
  await repo.merge("main", "compainy/card-1", "M");
  await repo.restart(tree, "main");
  await repo.discardChanges(tree);
  expect(existsSync(join(tree, "lib/.git"))).toBe(false);
  await poison();
  await repo.removeWorktree(tree);
  await repo.ensureWorktree(tree, "compainy/card-1", "main", true);
  expect(existsSync(join(root, "ran"))).toBe(false);
});

test("resets and cleans only its own folders", async () => {
  await writeFile(join(path, "mine.txt"), "mine\n");
  await expect(repo.discardChanges(path)).rejects.toThrow("isn't a compAIny worktree");
  await expect(repo.removeWorktree(path)).rejects.toThrow("isn't a compAIny worktree");
  await expect(repo.deleteBranch("main")).rejects.toThrow("isn't a compAIny branch");
  await symlink(path, join(tree, "link"));
  await repo.discardChanges(tree);
  expect(await readFile(join(path, "mine.txt"), "utf8")).toBe("mine\n");
});

test("refuses to hand in a merge with conflict markers, and keeps the merge open", async () => {
  await writeFile(join(tree, "README.md"), "# Theirs\n");
  await commit();
  await ownerGit(path, "commit", "--quiet", "--allow-empty", "-m", "x");
  await writeFile(join(path, "README.md"), "# Mine\n");
  await ownerGit(path, "commit", "--quiet", "-am", "Mine");
  expect(await repo.merge("main", "compainy/card-1", "M")).toEqual({ status: "conflict", files: ["README.md"] });
  expect(await ownerGit(path, "status", "--porcelain")).toBe("");

  await repo.startMerge(tree, "main");
  await repo.startMerge(tree, "main");
  expect(await repo.conflictedFiles(tree)).toEqual(["README.md"]);
  await expect(commit()).rejects.toThrow("conflict markers in README.md");
  await writeFile(join(tree, "README.md"), "# Both\n");
  await commit();
  expect(await repo.merge("main", "compainy/card-1", "M")).toEqual({ status: "merged" });
  expect(await repo.merge("main", "compainy/card-1", "M")).toEqual({ status: "up_to_date" });
  expect(await readFile(join(path, "README.md"), "utf8")).toBe("# Both\n");
});

test("won't move a branch that a rebase is working on, or overwrite an ignored file", async () => {
  await writeFile(join(tree, "local.cfg"), "theirs\n");
  await commit();
  await writeFile(join(path, ".git/info/exclude"), "local.cfg\n");
  await writeFile(join(path, "local.cfg"), "mine\n");
  await expect(repo.merge("main", "compainy/card-1", "M")).rejects.toThrow("nothing was merged");
  expect(await readFile(join(path, "local.cfg"), "utf8")).toBe("mine\n");

  await ownerGit(path, "checkout", "--quiet", "--detach");
  await mkdir(join(path, ".git/rebase-merge"));
  await writeFile(join(path, ".git/rebase-merge/head-name"), "refs/heads/main\n");
  await expect(repo.merge("main", "compainy/card-1", "M")).rejects.toThrow("rebase");
});

test("opens repositories, and explains the ones it can't use", async () => {
  const open = (input: string, create = false) => openRepo(input, create, join(root, "home"));
  expect(await open(path)).toEqual({ path, defaultBranch: "main" });
  await ownerGit(path, "checkout", "--quiet", "-b", "other");
  expect((await open(path)).defaultBranch).toBe("other");
  const pick = (branch: string, at = path) => openRepo(at, true, join(root, "home"), branch);
  expect((await pick("main")).defaultBranch).toBe("main");
  await expect(pick("nope")).rejects.toThrow('no branch "nope"');
  await expect(pick("compainy/card-1")).rejects.toThrow("compAIny's own");
  expect((await pick("trunk", join(root, "new"))).defaultBranch).toBe("trunk");
  await ownerGit(path, "checkout", "--quiet", "--detach");
  await expect(open(path)).rejects.toThrow("no branch checked out");
  await mkdir(join(path, "sub"));
  await expect(open(join(path, "sub"))).rejects.toThrow("inside another repository");
  await expect(open("relative")).rejects.toThrow("full path");
  await expect(open(join(root, "nowhere"))).rejects.toThrow("no folder");

  const plain = join(root, "plain");
  await mkdir(plain);
  await expect(open(plain)).rejects.toThrow("isn't a git repository");
  await writeFile(join(plain, "work.txt"), "w");
  await expect(open(plain, true)).rejects.toThrow("already has files");

  // No commits yet: fine when empty, refused when the team would miss the files.
  await ownerGit(plain, "init", "--quiet", "--initial-branch=trunk");
  await expect(open(plain)).rejects.toThrow("no commits yet");
  await rm(join(plain, "work.txt"));
  expect((await open(plain)).defaultBranch).toBe("trunk");
  expect(await ownerGit(plain, "status", "--porcelain")).toBe("");

  const fresh = await open(join(root, "a/b/fresh"), true);
  expect(await ownerGit(fresh.path, "rev-list", "--count", "main")).toBe("1");
});
