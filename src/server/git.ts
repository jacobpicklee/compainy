// Every git command compAIny runs. The repository belongs to the owner, so:
// nothing here pushes, stashes, or changes the owner's own checkout, except for
// the fast-forward at approval when their checkout is clean and on that branch, and
// for ignored files that the Janitor may throw away.
import { constants, existsSync } from "node:fs";
import { copyFile, lstat, mkdir, readdir, readFile, realpath, rename, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, isAbsolute, join, resolve, sep } from "node:path";
import { messageOf, Refusal } from "./errors.ts";
import { PICTURES_FOLDER } from "./pictures.ts";

const MB = 1024 * 1024;
const BRANCH_PREFIX = "compainy/";
/** What is on its way out, next to the worktrees. */
const TRASH_PREFIX = "trash-";

/**
 * The owner's git settings apply, except the ones that could block an automated
 * commit, run code from a folder an agent controls, or touch unrelated work.
 */
const CONFIG = [
  "core.hooksPath=/dev/null",
  "core.fsmonitor=false",
  "core.quotePath=false",
  "core.safecrlf=false",
  "commit.gpgSign=false",
  "merge.autoStash=false",
  "merge.verifySignatures=false",
  "merge.conflictStyle=merge",
  "rerere.enabled=false",
  "submodule.recurse=false",
  "diff.ignoreSubmodules=all",
  "gc.auto=0",
  "maintenance.auto=false",
].flatMap((setting) => ["-c", setting]);

interface Options {
  cwd: string;
  /** Exit codes that aren't failures. Default only 0. */
  ok?: number[];
  /** Name that goes on commits. */
  who?: string;
  input?: string;
}

async function git(args: string[], { cwd, ok = [0], who = "compAIny", input }: Options) {
  const env: Record<string, string> = {};
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !key.startsWith("GIT_")) env[key] = value;
  }
  Object.assign(env, {
    LC_ALL: "C",
    GIT_TERMINAL_PROMPT: "0",
    GIT_OPTIONAL_LOCKS: "0",
    GIT_EDITOR: "true",
    // Set here, so a missing git identity can't stop a commit.
    GIT_AUTHOR_NAME: who,
    GIT_AUTHOR_EMAIL: "compainy@localhost",
    GIT_COMMITTER_NAME: "compAIny",
    GIT_COMMITTER_EMAIL: "compainy@localhost",
  });
  if (!existsSync(cwd)) throw new Refusal(`The folder ${cwd} no longer exists.`);
  const child = Bun.spawn(["git", ...CONFIG, ...args], {
    cwd,
    env,
    stdin: input === undefined ? "ignore" : new Blob([input]),
    stdout: "pipe",
    stderr: "pipe",
    timeout: 10 * 60_000,
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (!ok.includes(code)) {
    const command = args.find((arg) => !arg.startsWith("-"));
    throw new Error(`git ${command} failed: ${(err.trim() || out.trim() || `exit code ${code}`).slice(0, 2000)}`);
  }
  return { out, code };
}

const splitZ = (text: string) => text.split("\0").filter(Boolean);
const ref = (branch: string) => `refs/heads/${branch}`;

export async function checkGitVersion() {
  const { out } = await git(["--version"], { cwd: homedir() });
  const [major = 0, minor = 0] = (out.match(/(\d+)\.(\d+)/) ?? []).slice(1).map(Number);
  if (major < 2 || (major === 2 && minor < 38)) {
    throw new Error(`compAIny needs git 2.38 or newer. This is ${out.trim()}.`);
  }
}

// ---- Choosing a repository ------------------------------------------------

/** Checks a path the owner typed, and creates the repository when asked to. */
export async function openRepo(
  input: string,
  createRepo: boolean,
  home: string,
  wantedBranch?: string,
): Promise<{ path: string; defaultBranch: string }> {
  const bad = (message: string) => new Refusal(message, 400);
  const expanded = expandHome(input);
  if (!isAbsolute(expanded)) throw bad('Give the full path of the repository, starting with "/" or "~/".');
  let path = resolve(expanded);

  const stat = await lstat(path).catch(() => null);
  if (!stat && !createRepo) throw bad(`There is no folder at ${path}.`);
  if (stat) path = await realpath(path);
  if (stat && !(await lstat(path)).isDirectory()) throw bad(`${path} is a file, not a folder.`);
  if (path === home || path.startsWith(home + sep)) throw bad("That folder is compAIny's own data folder.");

  const probe = stat ? await git(["rev-parse", "--show-toplevel"], { cwd: path, ok: [0, 128] }) : null;
  const top = probe?.code === 0 ? await realpath(probe.out.trim()) : null;

  if (top !== path) {
    if (stat && (await git(["rev-parse", "--is-bare-repository"], { cwd: path, ok: [0, 128] })).out.trim() === "true") {
      throw bad(`${path} is a bare repository. compAIny needs one with a working folder.`);
    }
    if (!createRepo) {
      throw bad(
        top ? `${path} is inside another repository. Use ${top} instead.` : `${path} isn't a git repository.`,
      );
    }
    if (stat && (await readdir(path)).some((name) => name !== ".DS_Store")) {
      throw bad(
        `${path} already has files but isn't a git repository. Run "git init" there and commit the files you want the team to see, then add it again.`,
      );
    }
    const first = wantedBranch ?? "main";
    if ((await git(["check-ref-format", "--branch", first], { cwd: homedir(), ok: [0, 128] })).code !== 0) {
      throw bad(`"${first}" isn't a possible branch name.`);
    }
    await mkdir(path, { recursive: true });
    path = await realpath(path);
    await git(["init", "--quiet", `--initial-branch=${first}`], { cwd: path });
  }

  const branches = (await git(["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads"], { cwd: path })).out
    .split("\n")
    .filter(Boolean);
  const current = (await git(["symbolic-ref", "--quiet", "--short", "HEAD"], { cwd: path, ok: [0, 1] })).out.trim();

  if (branches.length === 0) {
    const files = await git(["status", "--porcelain"], { cwd: path });
    if (files.out.trim()) {
      throw bad(
        `${path} has files but no commits yet, so the team couldn't see them. Make a first commit, then add it again.`,
      );
    }
    const defaultBranch = current || "main";
    if (wantedBranch && wantedBranch !== defaultBranch) {
      throw bad(`${path} has no commits yet, so its only branch is "${defaultBranch}".`);
    }
    // An empty first commit gives branches something to start from.
    const tree = (await git(["hash-object", "-t", "tree", "-w", "--stdin"], { cwd: path })).out.trim();
    const commit = (await git(["commit-tree", tree, "-m", "Initial commit"], { cwd: path })).out.trim();
    await git(["update-ref", ref(defaultBranch), commit, ""], { cwd: path });
    return { path, defaultBranch };
  }

  const defaultBranch = wantedBranch ?? current;
  if (!defaultBranch) throw bad(`${path} has no branch checked out. Say which branch the team should work from.`);
  await checkBaseBranch(path, defaultBranch);
  return { path, defaultBranch };
}

/** Whether there is anything on the branch for an agent to read. */
export async function hasFiles(path: string, branch: string): Promise<boolean> {
  return (await git(["ls-tree", "--name-only", ref(branch)], { cwd: path })).out.trim() !== "";
}

/** A branch that cards may start from and merge into. */
export async function checkBaseBranch(path: string, branch: string): Promise<void> {
  if (branch.startsWith(BRANCH_PREFIX)) throw new Refusal(`"${branch}" is a branch of compAIny's own. Pick one of yours.`, 400);
  if ((await git(["show-ref", "--verify", "--quiet", ref(branch)], { cwd: path, ok: [0, 1, 128] })).code !== 0) {
    throw new Refusal(`There is no branch "${branch}" in ${path}.`, 400);
  }
}

/** Whether git ignores a path, and nothing in it is tracked. */
export async function isIgnored(repoPath: string, path: string): Promise<boolean> {
  if ((await git(["ls-files", "-z", "--", `:(literal)${path}`], { cwd: repoPath })).out) return false;
  // A pattern like "target/" only matches a folder that isn't there yet with the slash.
  for (const form of [path, `${path}/`]) {
    if ((await git(["check-ignore", "--quiet", "--", form], { cwd: repoPath, ok: [0, 1] })).code === 0) return true;
  }
  return false;
}

/** Everything git tracks, also what isn't on the disk right now. */
export const trackedFiles = async (repoPath: string) => splitZ((await git(["ls-files", "-z"], { cwd: repoPath })).out);

/** Which of these paths git ignores. It doesn't say whether something in them is tracked. */
export async function ignoredAmong(repoPath: string, paths: string[]): Promise<Set<string>> {
  if (!paths.length) return new Set();
  // With "./", a path that starts with ":" is only a path.
  const { out } = await git(["check-ignore", "-z", "--stdin"], { cwd: repoPath, ok: [0, 1], input: paths.map((path) => `./${path}\0`).join("") });
  return new Set(splitZ(out).map((path) => path.slice(2)));
}

/** What git ignores: whole folders where it can, and single files elsewhere. */
export async function ignoredThings(repoPath: string): Promise<string[]> {
  const { out } = await git(["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--directory"], { cwd: repoPath });
  return splitZ(out).map((path) => path.replace(/\/$/, ""));
}

/** Lines of tracked files that hold one of these words, in any case, as checked out and as on the branch. Markdown doesn't count. */
export async function linesWith(repoPath: string, branch: string, words: string[]): Promise<{ file: string; text: string }[]> {
  if (!words.length) return [];
  // An accented letter can be written in two ways.
  const input = words.flatMap((word) => [word.normalize("NFC"), word.normalize("NFD")]).join("\n");
  const search = async (where: string[]) => {
    const args = ["grep", "-z", "--text", "--ignore-case", "--fixed-strings", "--no-color", "--no-line-number", "--no-column", "-f", "-"];
    const { out } = await git([...args, ...where, "--", ".", ":(exclude,icase)*.md"], { cwd: repoPath, ok: [0, 1], input });
    return out.split("\n").filter(Boolean).map((line) => {
      const end = line.indexOf("\0");
      return { file: line.slice(where[0] ? where[0].length + 1 : 0, end), text: line.slice(end + 1) };
    });
  };
  return [...(await search([])), ...(await search([ref(branch)]))];
}

export const expandHome = (path: string) => (path === "~" || path.startsWith("~/") ? join(homedir(), path.slice(1)) : path);

/** True if `path`, below `root`, can be reached without going through a symlink. */
async function isPlainPath(root: string, path: string): Promise<boolean> {
  let at = root;
  for (const part of path.split("/")) {
    at = join(at, part);
    const stat = await lstat(at).catch(() => null);
    if (!stat) return true;
    if (stat.isSymbolicLink()) return false;
  }
  return true;
}

// ---- What agents may hand in ----------------------------------------------

const DEPENDENCY_FOLDERS = new Set([
  "node_modules",
  "bower_components",
  ".venv",
  "venv",
  "site-packages",
  "__pycache__",
  ".gradle",
  "Pods",
]);
const SECRET_FILES =
  /^(\.env(\..+)?|\.envrc|\.netrc|\.pgpass|\.git-credentials|id_(rsa|dsa|ecdsa|ed25519)|.+\.(pem|key|p12|pfx|keystore|jks)|credentials\.json|service-account.*\.json)$/i;
const SAFE_SECRET_FILES = /\.(example|sample|template|dist|pub)$/i;
const SECRET_TEXT: [RegExp, string][] = [
  [/-----BEGIN ([A-Z]+ )*PRIVATE KEY-----/, "a private key"],
  [/\b(AKIA|ASIA)[0-9A-Z]{16}\b/, "an AWS key"],
  [/\bsk-ant-[\w-]{20,}/, "an Anthropic key"],
  [/\bsk-(proj-)?[A-Za-z0-9_]{32,}/, "an API key"],
  [/\b[sr]k_live_[A-Za-z0-9]{20,}/, "a Stripe key"],
  [/\b(gh[pousr]_[A-Za-z0-9]{36}|github_pat_\w{50,})/, "a GitHub token"],
  [/\bxox[abprs]-[\w-]{20,}/, "a Slack token"],
  [/\bAIza[\w-]{35}/, "a Google key"],
];

const list = (names: string[]) => names.slice(0, 5).join(", ") + (names.length > 5 ? ` and ${names.length - 5} more` : "");

/** "behind" means that `target` has something `source` lacks, when that isn't wanted. */
export type MergeResult = { status: "merged" | "up_to_date" | "behind" } | { status: "conflict"; files: string[] };

// ---- One company's repository ---------------------------------------------

export class Repo {
  private commonDir: string | null = null;
  private queue: Promise<unknown> = Promise.resolve();

  constructor(
    readonly path: string,
    /** Where this company's worktrees live. Real path, outside the repository. */
    readonly worktreeRoot: string,
  ) {}

  /** Runs one thing at a time, so git writes and the state changes that go with them never interleave. */
  lock<T>(fn: () => Promise<T>): Promise<T> {
    const run = this.queue.then(fn, fn);
    this.queue = run.catch(() => {});
    return run;
  }

  private git(args: string[], options: Omit<Options, "cwd"> = {}) {
    return git(args, { cwd: this.path, ...options });
  }

  /**
   * Git inside one of our worktrees. The git folder is named explicitly: an agent
   * can rewrite the worktree's `.git` file, and must not get to choose the config.
   */
  private async inWorktree(path: string, args: string[], options: Omit<Options, "cwd"> = {}) {
    const gitDir = await this.gitDirOf(path);
    if (!gitDir) throw new Error(`${path} isn't one of this repository's worktrees.`);
    return git([`--git-dir=${gitDir}`, `--work-tree=${path}`, ...args], { cwd: path, ...options });
  }

  private async common(): Promise<string> {
    if (this.commonDir) return this.commonDir;
    const { out } = await this.git(["rev-parse", "--path-format=absolute", "--git-common-dir"]);
    return (this.commonDir = out.trim());
  }

  /** The repository's own record of a worktree of ours, or null. */
  private async gitDirOf(path: string): Promise<string | null> {
    if (!resolve(path).startsWith(this.worktreeRoot + sep)) throw new Error(`${path} isn't a compAIny worktree.`);
    const root = join(await this.common(), "worktrees");
    for (const name of await readdir(root).catch(() => [])) {
      const target = await readFile(join(root, name, "gitdir"), "utf8").catch(() => "");
      if (target.trim() === join(path, ".git")) return join(root, name);
    }
    return null;
  }

  async branchExists(branch: string): Promise<boolean> {
    return (await this.git(["show-ref", "--verify", "--quiet", ref(branch)], { ok: [0, 1] })).code === 0;
  }

  /** A branch name nobody is using yet, from the wanted one. */
  async freeBranch(wanted: string): Promise<string> {
    let name = wanted;
    for (let n = 2; await this.branchExists(name); n++) name = `${wanted}-r${n}`;
    return name;
  }

  async tip(branch: string): Promise<string> {
    const { out, code } = await this.git(["rev-parse", "--verify", "--quiet", `${ref(branch)}^{commit}`], { ok: [0, 1] });
    if (code !== 0) throw new Error(`The branch "${branch}" doesn't exist any more.`);
    return out.trim();
  }

  async isAncestor(ancestor: string, commit: string): Promise<boolean> {
    return (await this.git(["merge-base", "--is-ancestor", ancestor, commit], { ok: [0, 1] })).code === 0;
  }

  // ---- Worktrees

  /**
   * Makes sure `path` is a worktree on `branch` (created from `base` if new), or
   * with no branch, one that only looks at `base`. `fresh` throws away whatever
   * is there, for a folder whose creation was cut short.
   */
  async ensureWorktree(path: string, branch: string | null, base: string, fresh: boolean): Promise<void> {
    const registered = await this.gitDirOf(path);
    if (registered && existsSync(path) && !fresh) return;
    if (registered || existsSync(path)) await this.removeWorktree(path);
    await mkdir(this.worktreeRoot, { recursive: true });
    if (branch) {
      if (!(await this.branchExists(branch))) {
        await this.git(["branch", "--no-track", branch, await this.tip(base)]);
      }
      await this.git(["worktree", "add", "--quiet", path, branch]);
    } else {
      await this.git(["worktree", "add", "--quiet", "--detach", path, await this.tip(base)]);
    }
  }

  async removeWorktree(path: string): Promise<void> {
    const registered = await this.gitDirOf(path); // also checks that the path is ours
    // Moved aside first: deleting a build folder takes a while, and this holds up the repository.
    if (existsSync(path)) await rename(path, join(this.worktreeRoot, `${TRASH_PREFIX}${crypto.randomUUID()}`));
    if (registered) await this.git(["worktree", "remove", "--force", "--force", path]);
  }

  /** Takes something out of the owner's checkout, into the trash. Whether it may go is for the caller to know. */
  async throwAway(path: string): Promise<void> {
    await mkdir(this.worktreeRoot, { recursive: true });
    await rename(join(this.path, path), join(this.worktreeRoot, `${TRASH_PREFIX}${crypto.randomUUID()}`));
  }

  /** Deletes what is in the trash. Needs no lock. */
  async emptyTrash(): Promise<void> {
    for (const name of await readdir(this.worktreeRoot).catch(() => [])) {
      if (name.startsWith(TRASH_PREFIX)) await rm(join(this.worktreeRoot, name), { recursive: true, force: true });
    }
  }

  /**
   * Clones a git-ignored folder, such as a build cache, into a new worktree without
   * using disk space for it. Returns why it didn't, or null. `cp -c` quietly makes a
   * full copy where cloning isn't possible, so that is ruled out first.
   */
  async cloneInto(worktree: string, from: string, path: string, signal: AbortSignal): Promise<string | null> {
    const [source, target] = [join(from, path), join(worktree, path)];
    if (!(await isPlainPath(from, path)) || !(await isPlainPath(worktree, path))) return `${path} goes through a symlink`;
    const stat = await lstat(source).catch(() => null);
    if (!stat) return `${source} doesn't exist`;
    if (existsSync(target)) return `the branch has its own ${path}`;
    if ((await this.inWorktree(worktree, ["check-ignore", "--quiet", "--", `${path}/`], { ok: [0, 1] })).code !== 0) {
      return `git doesn't ignore ${path} on this branch, so it could end up in a commit`;
    }
    await mkdir(join(target, ".."), { recursive: true });
    if (!(await canClone(stat.dev, join(target, "..")))) {
      return `${source} can't be cloned to ${this.worktreeRoot} without copying all of it. Both have to be on the same APFS disk`;
    }
    const child = Bun.spawn(["cp", "-c", "-R", "-p", source, target], { stdin: "ignore", stdout: "ignore", stderr: "pipe", signal });
    const [err, code] = await Promise.all([new Response(child.stderr).text(), child.exited]);
    if (code === 0) return null;
    // Half a build cache or package folder is worse than none.
    await rm(target, { recursive: true, force: true });
    return `cloning ${source} failed: ${cutLines(err) || `exit code ${code}`}`;
  }

  async deleteBranch(branch: string): Promise<void> {
    if (!branch.startsWith(BRANCH_PREFIX)) throw new Error(`${branch} isn't a compAIny branch.`);
    if (await this.branchExists(branch)) await this.git(["branch", "--quiet", "-D", branch]);
  }

  /** Throws away uncommitted changes in one of our worktrees. Ignored files, like installed packages, stay. */
  async discardChanges(path: string): Promise<void> {
    for (const folder of await this.nestedRepos(path)) {
      if (await isPlainPath(path, folder)) await rm(join(path, folder, ".git"), { recursive: true, force: true });
    }
    await this.inWorktree(path, ["reset", "--quiet", "--hard"]);
    await this.inWorktree(path, ["clean", "--quiet", "-ffd"]);
  }

  /** A git process killed along with the server leaves lock files that would block every later command. */
  async clearStaleLocks(path: string): Promise<void> {
    const gitDir = await this.gitDirOf(path);
    if (!gitDir) return;
    for (const name of ["index.lock", "HEAD.lock"]) await rm(join(gitDir, name), { force: true });
  }

  async clearStaleBranchLock(branch: string): Promise<void> {
    if (branch.startsWith(BRANCH_PREFIX)) await rm(join(await this.common(), `${ref(branch)}.lock`), { force: true });
  }

  /**
   * Folders with a `.git` of their own, other than in ignored ones. Git itself
   * doesn't mention one that appears in a folder with tracked files.
   */
  private async nestedRepos(path: string): Promise<string[]> {
    const { out } = await this.inWorktree(path, ["ls-files", "-z", "--cached", "--others", "--exclude-standard"]);
    const folders = new Set<string>();
    for (const file of splitZ(out)) {
      for (let at = file.lastIndexOf("/"); at > 0; at = file.lastIndexOf("/", at - 1)) {
        const folder = file.slice(0, at);
        if (folders.has(folder)) break;
        folders.add(folder);
      }
    }
    const found: string[] = [];
    for (const folder of folders) if (await lstat(join(path, folder, ".git")).catch(() => null)) found.push(folder);
    return found;
  }

  // ---- Committing

  /**
   * Commits everything in a worktree and returns the commit. Throws a Refusal the
   * agent can act on, also when there is still nothing after `since`: work that was
   * committed just before a crash counts, until it has been recorded.
   */
  async commitAll(
    path: string,
    message: string,
    who: string,
    options: { since?: string } = {},
  ): Promise<string> {
    const nested = await this.nestedRepos(path);
    if (nested.length) {
      // The sandbox lets an agent move such a folder, but not change the .git in it.
      throw new Refusal(
        `There is a .git inside ${list(nested)}, and a repository inside the repository can't be committed. You can't delete that .git where it is, so move the folder that holds it to $TMPDIR. If you need its files, delete the .git there and move the folder back. Then submit again.`,
      );
    }
    const merging = await this.isMerging(path);
    if (merging) await this.refuseConflictMarkers(path);

    // The disk ignores case, so this has to as well.
    await this.inWorktree(path, ["add", "--all", "--", ".", `:(exclude,icase)${PICTURES_FOLDER}`]);
    let changes = await this.stagedChanges(path, "HEAD");
    if (merging) {
      // Only what the developer did. The rest of the merge has been accepted before.
      const other = new Set((await this.stagedChanges(path, "MERGE_HEAD")).map((change) => change.path));
      changes = changes.filter((change) => other.has(change.path));
    }
    const head = async () => (await this.inWorktree(path, ["rev-parse", "HEAD"])).out.trim();
    if (changes.length === 0 && !merging) {
      const commit = await head();
      if (commit !== options.since) return commit;
      throw new Refusal("Nothing has changed yet. Make the change in your working folder, then submit.");
    }
    try {
      await this.refuseUnwanted(path, changes);
    } catch (error) {
      // Unstage new files again, or adding them to .gitignore would have no effect.
      const added = changes.filter((change) => change.added).map((change) => `${change.path}\0`);
      await this.inWorktree(path, ["update-index", "--force-remove", "-z", "--stdin"], { input: added.join("") });
      throw error;
    }
    await this.inWorktree(path, ["commit", "--quiet", "--no-verify", "--cleanup=whitespace", "-m", message], { who });
    return head();
  }

  private async stagedChanges(path: string, against: string) {
    const fields = splitZ(
      (
        await this.inWorktree(path, ["diff", "--cached", "--name-status", "-z", "--no-renames", "--no-ext-diff", against])
      ).out,
    );
    const changes: { added: boolean; path: string }[] = [];
    for (let i = 0; i + 1 < fields.length; i += 2) {
      changes.push({ added: fields[i] === "A", path: fields[i + 1]! });
    }
    return changes;
  }

  private async refuseUnwanted(path: string, changes: { added: boolean; path: string }[]) {
    const added = changes.filter((change) => change.added).map((change) => change.path);
    const folders = new Set(
      added.flatMap((file) => {
        const parts = file.split("/");
        // Build tools mark their output folders, such as Rust's target/, with this file.
        if (parts.length > 1 && parts.at(-1) === "CACHEDIR.TAG") return [`${parts.slice(0, -1).join("/")}/`];
        const at = parts.findIndex((part, i) => i < parts.length - 1 && DEPENDENCY_FOLDERS.has(part));
        return at < 0 ? [] : [`${parts.slice(0, at + 1).join("/")}/`];
      }),
    );
    if (folders.size) {
      throw new Refusal(`Installed packages and build output can't be committed: ${list([...folders])}. Add them to .gitignore, then submit again.`);
    }
    const secrets = added.filter((file) => SECRET_FILES.test(basename(file)) && !SAFE_SECRET_FILES.test(file));
    if (secrets.length) {
      throw new Refusal(
        `These look like they hold secrets and can't be committed: ${list(secrets)}. Delete them or add them to .gitignore, then submit again.`,
      );
    }
    const large: string[] = [];
    for (const change of changes) {
      const stat = await lstat(join(path, change.path)).catch(() => null);
      if (stat?.isFile() && stat.size > 5 * MB) large.push(change.path);
    }
    if (large.length) {
      throw new Refusal(`These files are over 5 MB and can't be committed: ${list(large)}. Remove or ignore them, then submit again.`);
    }

    const wanted = new Set(changes.map((change) => change.path));
    const patch = (
      await this.inWorktree(path, ["diff", "--cached", "-U0", "--no-color", "--no-renames", "--no-ext-diff", "--no-textconv", "HEAD"])
    ).out;
    let file = "";
    let previous = "";
    for (const line of patch.split("\n")) {
      const header = line.startsWith("+++ ") && previous.startsWith("--- ");
      previous = line;
      if (header) file = line.replace(/^\+\+\+ (b\/)?/, "").replace(/\t$/, "");
      else if (line.startsWith("+") && wanted.has(file)) {
        const found = SECRET_TEXT.find(([pattern]) => pattern.test(line));
        if (found) {
          throw new Refusal(
            `${file} contains what looks like ${found[1]}. Take it out (read it from the environment instead), then submit again.`,
          );
        }
      }
    }
  }

  // ---- Merging

  async isMerging(path: string): Promise<boolean> {
    const gitDir = await this.gitDirOf(path);
    return gitDir !== null && existsSync(join(gitDir, "MERGE_HEAD"));
  }

  async conflictedFiles(path: string): Promise<string[]> {
    return splitZ((await this.inWorktree(path, ["diff", "--name-only", "--diff-filter=U", "-z"])).out);
  }

  private async refuseConflictMarkers(path: string) {
    const changed = splitZ((await this.inWorktree(path, ["diff", "--name-only", "-z", "HEAD"])).out);
    const left: string[] = [];
    for (const file of new Set(changed)) {
      const stat = await lstat(join(path, file)).catch(() => null);
      if (!stat?.isFile() || stat.size > 5 * MB) continue;
      const text = await readFile(join(path, file), "utf8");
      if (/^<{7} /m.test(text) && /^>{7} /m.test(text)) left.push(file);
    }
    if (left.length) throw new Refusal(`There are still conflict markers in ${list(left)}. Resolve them, then submit again.`);
  }

  /**
   * Merges `source` into the worktree without committing, leaving conflict markers.
   * Safe to repeat: does nothing while that merge is open or once it is committed.
   */
  async startMerge(path: string, source: string): Promise<void> {
    if (await this.isMerging(path)) return;
    const commit = await this.tip(source);
    const head = (await this.inWorktree(path, ["rev-parse", "HEAD"])).out.trim();
    if (await this.isAncestor(commit, head)) return;
    await this.discardChanges(path);
    await this.inWorktree(path, ["merge", "--quiet", "--no-ff", "--no-commit", ref(source)], { ok: [0, 1] });
    if (!(await this.isMerging(path))) throw new Error(`Couldn't start merging ${source}.`);
  }

  /** The folder that has `target` checked out, if any. Throws when that is the owner's and has uncommitted changes. */
  async readyForMerge(target: string): Promise<{ holder: string | null; ours: boolean }> {
    const holder = await this.checkoutOf(target);
    const ours = holder?.startsWith(this.worktreeRoot + sep) ?? false;
    if (holder && !ours) {
      const dirty = (await git(["status", "--porcelain", "--untracked-files=no"], { cwd: holder })).out.trimEnd();
      if (dirty) {
        const files = dirty.split("\n").map((line) => line.slice(3));
        throw new Refusal(
          `You have uncommitted changes on ${target} in ${holder} (${list(files)}). Commit or stash them, then approve again. Nothing was merged.`,
        );
      }
    }
    return { holder, ours };
  }

  /**
   * Merges one branch into another. The merge is worked out in git's object store
   * first, so a conflict leaves every branch and folder as it was. Safe to repeat.
   * With `needsLatest` it only merges a `source` that has everything on `target`.
   */
  async merge(target: string, source: string, message: string, needsLatest = false): Promise<MergeResult> {
    const into = await this.tip(target);
    const from = await this.tip(source);
    if (await this.isAncestor(from, into)) return { status: "up_to_date" };
    if (needsLatest && !(await this.isAncestor(into, from))) return { status: "behind" };

    const { holder, ours } = await this.readyForMerge(target);

    const tried = await this.git(["merge-tree", "--write-tree", "-z", "--name-only", "--no-messages", into, from], {
      ok: [0, 1],
    });
    const [tree, ...files] = splitZ(tried.out);
    if (tried.code === 1) return { status: "conflict", files };
    const commit = (
      await this.git(["commit-tree", tree!.trim(), "-p", into, "-p", from, "-m", message])
    ).out.trim();

    if (!holder) {
      await this.git(["update-ref", "-m", `compAIny: ${message.split("\n")[0]}`, ref(target), commit, into]);
    } else if (ours) {
      await this.discardChanges(holder);
      await this.inWorktree(holder, ["merge", "--quiet", "--ff-only", commit]);
    } else {
      try {
        // Git refuses by itself if this would overwrite any file that isn't committed.
        await git(["merge", "--quiet", "--ff-only", "--no-overwrite-ignore", commit], { cwd: holder });
      } catch (error) {
        throw new Refusal(`Git wouldn't update ${target} in ${holder}, so nothing was merged. ${messageOf(error)}`);
      }
    }
    return { status: "merged" };
  }

  /** Why the owner's checkout isn't what was merged, or null when a deploy can build from it. */
  async notReadyToDeploy(branch: string): Promise<string | null> {
    const current = (await this.git(["symbolic-ref", "--quiet", "--short", "HEAD"], { ok: [0, 1] })).out.trim();
    if (current !== branch) return `${this.path} has ${current || "no branch"} checked out. Check out ${branch} there, then try again.`;
    const changed = (await this.git(["status", "--porcelain"])).out.trimEnd();
    if (!changed) return null;
    return `You have uncommitted changes in ${this.path} (${list(changed.split("\n").map((line) => line.slice(3)))}). Commit or stash them, then try again.`;
  }

  /** Points a worktree whose branch has no work yet at the newest `base`. */
  async restart(path: string, base: string): Promise<void> {
    await this.inWorktree(path, ["reset", "--quiet", "--hard", await this.tip(base)]);
    await this.inWorktree(path, ["clean", "--quiet", "-ffd"]);
  }

  /** Brings a worktree up to the newest `base` if nothing has been done in it, neither committed nor in its files. */
  async catchUp(path: string, base: string): Promise<void> {
    const tip = await this.tip(base);
    const head = (await this.inWorktree(path, ["rev-parse", "HEAD"])).out.trim();
    if ((await this.inWorktree(path, ["status", "--porcelain"])).out.trim() || !(await this.isAncestor(head, tip))) return;
    await this.inWorktree(path, ["merge", "--quiet", "--ff-only", tip]);
  }

  /** The folder that has a branch checked out, or null. */
  private async checkoutOf(branch: string): Promise<string | null> {
    const entries = (await this.git(["worktree", "list", "--porcelain", "-z"])).out.split("\0\0");
    for (const entry of entries) {
      const lines = entry.split("\0");
      const path = lines.find((line) => line.startsWith("worktree "))?.slice("worktree ".length);
      if (!path || !existsSync(path)) continue;
      if (lines.includes(`branch ${ref(branch)}`)) return path;
      if (lines.includes("detached")) {
        // A rebase or bisect detaches HEAD but still owns the branch.
        const gitDir = (await git(["rev-parse", "--absolute-git-dir"], { cwd: path })).out.trim();
        for (const file of ["rebase-merge/head-name", "rebase-apply/head-name", "BISECT_START"]) {
          const name = (await readFile(join(gitDir, file), "utf8").catch(() => "")).trim();
          if (name === branch || name === ref(branch)) {
            throw new Refusal(
              `A rebase or bisect of ${branch} is in progress in ${path}. Finish it, then approve again. Nothing was merged.`,
            );
          }
        }
      }
    }
    return null;
  }

  // ---- Looking

  async mergeBase(a: string, b: string): Promise<string> {
    return (await this.git(["merge-base", a, b])).out.trim();
  }

  async changedFiles(from: string, to: string): Promise<string[]> {
    return splitZ((await this.git(["diff", "--name-only", "-z", "--no-renames", "--no-ext-diff", from, to])).out);
  }

  /** A file as it was in a commit, or null if it wasn't there. */
  async fileAt(commit: string, path: string): Promise<string | null> {
    const { out, code } = await this.git(["cat-file", "blob", `${commit}:${path}`], { ok: [0, 128] });
    return code === 0 ? out : null;
  }

  async diff(from: string, to: string, maxChars: number): Promise<{ patch: string; truncated: boolean }> {
    return this.patch(["diff", "--no-color", "--no-ext-diff", "--no-textconv", from, to], maxChars);
  }

  /**
   * What was done by hand on a branch since `from`, where other work was merged into it: of a merge,
   * only how it differs from what git would have made of it by itself, conflict markers included.
   */
  async mergeDiff(from: string, to: string, maxChars: number): Promise<{ patch: string; truncated: boolean }> {
    return this.patch(["log", "--no-color", "--no-ext-diff", "--no-textconv", "--format=%n%s%n", "--patch", ...byHand(from, to)], maxChars);
  }

  /** The files that `mergeDiff` is about. */
  async filesByHand(from: string, to: string): Promise<string[]> {
    return splitZ((await this.git(["log", "--no-ext-diff", "--no-renames", "--format=", "--name-only", "-z", ...byHand(from, to)])).out);
  }

  private async patch(args: string[], maxChars: number) {
    const { out } = await this.git(args);
    return { patch: out.slice(0, maxChars), truncated: out.length > maxChars };
  }
}

const byHand = (from: string, to: string) => ["--remerge-diff", "--first-parent", "--reverse", `${from}..${to}`];

const cutLines = (text: string) => text.trim().split("\n").slice(0, 3).join("; ").slice(0, 500);

async function canClone(sourceDevice: number, folder: string): Promise<boolean> {
  if ((await lstat(folder)).dev !== sourceDevice) return false;
  const probe = join(folder, `.compainy-${crypto.randomUUID()}`);
  try {
    await writeFile(probe, "x");
    await copyFile(probe, `${probe}-clone`, constants.COPYFILE_FICLONE_FORCE);
    return true;
  } catch {
    return false;
  } finally {
    await rm(probe, { force: true });
    await rm(`${probe}-clone`, { force: true });
  }
}
