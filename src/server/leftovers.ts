// Finds old build leftovers in the owner's repository, and what of it may be thrown away.
// Nothing is deleted here, but what this calls safe is deleted outside any sandbox. So
// everything is looked at anew each time, and whatever is in doubt stays.
import type { Stats } from "node:fs";
import { lstat, readdir } from "node:fs/promises";
import { join } from "node:path";
import type { Cleaning, CleaningRule, Leftover } from "../shared/types.ts";
import { Refusal } from "./errors.ts";
import { ignoredAmong, ignoredThings, linesWith, trackedFiles } from "./git.ts";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
export const GB = 1e9;
/** Something may still be building there, whatever the rule says. */
const STILL_WARM_MS = 2 * HOUR;
/** What's worth telling the owner about when no rule covers it. */
const BIG = 0.5 * GB;
const OLD_MS = 14 * DAY;
/** Folders read at the same time. */
const READERS = 32;

const holds = (outer: string, inner: string) => inner === outer || inner.startsWith(`${outer}/`);
const overlap = (a: string, b: string) => holds(a, b) || holds(b, a);
/** The Mac's disk takes names that differ only in this for the same. */
const fold = (name: string) => name.normalize("NFC").toLowerCase();
export const total = (things: Leftover[]) => things.reduce((sum, { bytes }) => sum + bytes, 0);

/** What something with this name is, if it's never thrown away. */
function keepsake(name: string): string | null {
  if (/backup/i.test(name)) return "a backup";
  if (/\.(sqlite3?|db|dump|sql)(-wal|-shm|-journal|\.(gz|bz2|xz|zst|zip))?$/i.test(name)) return "a database";
  if (/^\.env(\..*)?$/i.test(name)) return "a file with secrets";
  if (/^\.git$/i.test(name)) return "a git repository";
  return null;
}

// ---- Rules -----------------------------------------------------------------

/** The folder a rule with "*" looks in and what names have to look like, or null for a rule without. */
function pattern(path: string): { folder: string; name: string } | null {
  const at = path.lastIndexOf("/");
  return path.includes("*") ? { folder: path.slice(0, at), name: path.slice(at + 1) } : null;
}

/** Compares piece by piece, so nothing but "*" has a special meaning. */
function matches(name: string, wanted: string): boolean {
  const [first = "", ...middle] = wanted.split("*");
  const last = middle.pop() ?? "";
  if (name.length < first.length + last.length || !name.startsWith(first) || !name.endsWith(last)) return false;
  const rest = name.slice(first.length, name.length - last.length);
  let at = 0;
  for (const piece of middle) {
    const found = rest.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  return true;
}

/** What's wrong with a path, whatever is on the disk. */
function pathProblem(path: string): string | null {
  const parts = path.split("/");
  if (parts.some((part) => ["", ".", ".."].includes(part) || part.startsWith("~"))) return 'must be inside the repository and written out, such as "target/debug".';
  if (/[\0-\x1f]/.test(path)) return "has a character in it that can't be used.";
  if (parts.slice(0, -1).some((part) => part.includes("*"))) return 'can have a "*" only in its last part, such as "target/content/*".';
  if (parts.length === 1 && path.includes("*")) return 'would match things at the top of the repository. Use "*" only inside a folder, such as "target/content/*".';
  const what = parts.map(keepsake).find(Boolean);
  return what ? `looks like ${what}, and that is never thrown away.` : null;
}

/** A path and every folder it's in. */
const upwards = (path: string) => path.split("/").map((_, i, parts) => parts.slice(0, i + 1).join("/"));

/** Tells whether something is, holds or is part of what git tracks. A submodule is tracked as a whole. */
async function tracking(repoPath: string): Promise<(path: string) => boolean> {
  const files = (await trackedFiles(repoPath)).map(fold);
  const [itself, around] = [new Set(files), new Set(files.flatMap(upwards))];
  return (path) => around.has(fold(path)) || upwards(fold(path)).some((outer) => itself.has(outer));
}

/** Throws with what's wrong with the first bad rule. The same is checked again before anything is deleted. */
export async function checkRules(rules: CleaningRule[], repoPath: string): Promise<void> {
  const isTracked = await tracking(repoPath);
  for (const { path, keep, days, overGb } of rules) {
    const bad = (problem: string) => new Refusal(`"${path}" ${problem}`, 400);
    const problem = pathProblem(path);
    if (problem) throw bad(problem);
    if (!Number.isInteger(keep) || keep < 0) throw bad("needs a whole number of things to keep, 0 or more.");
    if (!(days >= 0)) throw bad("needs a number of days, 0 or more.");
    if (overGb !== null && !(overGb >= 0)) throw bad("needs a number of GB, 0 or more, or none at all.");
    const reached = await reach(repoPath, pattern(path)?.folder ?? path);
    if (reached.problem) throw bad(`can't be used. ${reached.problem}`);
    if (isTracked(path)) throw bad("has files in it that git tracks, so it can't be thrown away.");
    // A pattern like "target/" only matches a folder that isn't there yet with the slash.
    if (!(await ignoredAmong(repoPath, [path, `${path}/`])).size) throw bad("isn't ignored by git, so it may be part of the project. Add it to .gitignore first.");
  }
}

/**
 * Goes to a path one part at a time, and says why what's there can't be trusted. `path` is how
 * far it came. Names have to be spelled as on the disk, or git wouldn't know what is meant.
 */
export async function reach(root: string, path: string): Promise<{ path: string; there: boolean; problem: string | null }> {
  const parts = path.split("/");
  for (let i = 0; i <= parts.length; i++) {
    const at = parts.slice(0, i).join("/");
    const names = await readdir(join(root, at)).catch((): string[] => []);
    if (at && names.some((name) => fold(name) === ".git")) return { path: at, there: true, problem: `${at} is a git repository of its own.` };
    const part = parts[i];
    if (part === undefined) break;
    const next = parts.slice(0, i + 1).join("/");
    if (!names.includes(part)) {
      const other = names.find((name) => fold(name) === fold(part));
      return { path: next, there: false, problem: other ? `On the disk, "${part}" is spelled "${other}".` : null };
    }
    const stat = await lstat(join(root, next)).catch(() => null);
    if (!stat) return { path: next, there: false, problem: null };
    if (stat.isSymbolicLink()) return { path: next, there: true, problem: `${next} is a symlink.` };
  }
  return { path, there: true, problem: null };
}

// ---- Measuring -------------------------------------------------------------

interface Measured {
  bytes: number;
  changedAt: number;
  /** Why it has to stay, if there is something in it that can't go. */
  why: string | null;
  /** Files with several names, by inode. Build tools make many of them, and each takes up space once. */
  linked: Map<number, number>;
}

/** Measures files and folders. What was measured once isn't read again. */
class Measure {
  private known = new Map<string, Promise<Measured>>();
  private reading = 0;
  private waiting: (() => void)[] = [];
  private disk: Promise<number>;

  constructor(
    private root: string,
    private signal: AbortSignal | undefined,
  ) {
    this.disk = lstat(`${root}/.`).then(({ dev }) => dev);
    this.disk.catch(() => {}); // Whoever asks for it hears about it.
  }

  /** Null if it's gone. */
  async of(path: string): Promise<Omit<Measured, "linked"> | null> {
    const stat = await lstat(join(this.root, path)).catch(() => null);
    if (!stat) return null;
    const { bytes, changedAt, why, linked } = await this.thing(path, stat);
    return { bytes: bytes + [...linked.values()].reduce((sum, size) => sum + size, 0), changedAt, why };
  }

  private async thing(path: string, stat: Stats): Promise<Measured> {
    const size = stat.blocks * 512;
    const isShared = stat.isFile() && stat.nlink > 1;
    const own: Measured = {
      bytes: isShared ? 0 : size,
      changedAt: stat.mtimeMs,
      // Deleting would go into it and empty that disk.
      why: stat.dev === (await this.disk) ? null : `Another disk is mounted at ${path}.`,
      linked: new Map(isShared ? [[stat.ino, size]] : []),
    };
    if (!stat.isDirectory() || own.why) return own;
    let folder = this.known.get(path);
    if (!folder) this.known.set(path, (folder = this.folder(path, own)));
    return folder;
  }

  private async folder(path: string, sum: Measured): Promise<Measured> {
    const folders: [string, Stats][] = [];
    await this.read(async () => {
      const names = await readdir(join(this.root, path)).catch(() => null);
      if (!names) sum.why ??= `${path} can't be read.`;
      await Promise.all(
        (names ?? []).map(async (name) => {
          const inside = `${path}/${name}`;
          const what = keepsake(name);
          if (what) sum.why ??= `It holds what looks like ${what}: ${inside}`;
          const stat = await lstat(join(this.root, inside)).catch(() => null);
          if (stat?.isDirectory()) folders.push([inside, stat]);
          else if (stat) add(sum, await this.thing(inside, stat));
        }),
      );
    });
    for (const inner of await Promise.all(folders.map(([inside, stat]) => this.thing(inside, stat)))) add(sum, inner);
    return sum;
  }

  /** Lets a few folders be read at a time, so that a large one doesn't fill the memory. */
  private async read(work: () => Promise<void>) {
    if (this.reading >= READERS) await new Promise<void>((go) => this.waiting.push(go));
    else this.reading++;
    try {
      this.signal?.throwIfAborted();
      await work();
    } finally {
      const next = this.waiting.shift();
      if (next) next();
      else this.reading--;
    }
  }
}

function add(sum: Measured, { bytes, changedAt, why, linked }: Measured) {
  sum.bytes += bytes;
  sum.changedAt = Math.max(sum.changedAt, changedAt);
  sum.why ??= why;
  for (const [inode, size] of linked) sum.linked.set(inode, size);
}

// ---- Choosing --------------------------------------------------------------

interface Match extends Leftover {
  why: string | null;
  /** Isn't really what the rule means, such as a symlink, so it doesn't count as one that is kept. */
  strange?: boolean;
}

export interface Place {
  repoPath: string;
  /** What's named in a file on this branch is in use, whatever is checked out. */
  branch: string;
  rules: CleaningRule[];
  now: number;
  signal?: AbortSignal;
}

/** Looks for what the rules would throw away now. `alsoFinds`: and for what else is big and old, which takes longer. */
export async function lookAround({ repoPath, branch, rules, now, signal }: Place, alsoFinds: boolean): Promise<Pick<Cleaning, "going" | "staying" | "found">> {
  const measure = new Measure(repoPath, signal);
  const isTracked = await tracking(repoPath);

  /** Gives each of these its size and age, and the reason why it can't go. */
  const judge = async (paths: string[], named: boolean): Promise<Match[]> => {
    const ignored = await ignoredAmong(repoPath, paths);
    const lines = (named ? await linesWith(repoPath, branch, paths.map(lastPart)) : []).map(({ file, text }) => ({ file, text: fold(text) }));
    const judged = paths.map(async (path): Promise<Match[]> => {
      const measured = await measure.of(path);
      if (!measured) return [];
      const what = path.split("/").map(keepsake).find(Boolean);
      const name = fold(lastPart(path));
      const line = lines.find(({ text }) => text.includes(name));
      const why =
        (what ? `It looks like ${what}.` : null) ??
        (isTracked(path) ? "Git tracks files in it." : null) ??
        (ignored.has(path) ? null : "Git doesn't ignore it.") ??
        measured.why ??
        (line ? `${line.file} names it.` : null);
      return [{ ...measured, path, why }];
    });
    return (await Promise.all(judged)).flat();
  };
  const strange = async (path: string, why: string): Promise<Match[]> => {
    const measured = await measure.of(path);
    return measured ? [{ ...measured, path, why, strange: true }] : [];
  };
  const matching = async ({ path }: CleaningRule): Promise<Match[]> => {
    if (pathProblem(path)) return [];
    const wanted = pattern(path);
    const reached = await reach(repoPath, wanted?.folder ?? path);
    if (reached.there && reached.problem) return strange(reached.path, reached.problem);
    if (!reached.there) return [];
    if (!wanted) return judge([path], false);
    const { folder } = wanted;
    const inside = (await readdir(join(repoPath, folder), { withFileTypes: true }).catch(() => []))
      // Finder's own file isn't one of the newest. And a name with a line break can't be looked for in files.
      .filter(({ name }) => matches(name, wanted.name) && name !== ".DS_Store" && !name.includes("\n"));
    const [links, things] = [inside.filter((entry) => entry.isSymbolicLink()), inside.filter((entry) => !entry.isSymbolicLink())];
    return [
      ...(await judge(things.map(({ name }) => `${folder}/${name}`), true)),
      ...(await Promise.all(links.map(({ name }) => strange(`${folder}/${name}`, "It's a symlink.")))).flat(),
    ];
  };

  const matched: Match[][] = [];
  for (const rule of rules) matched.push(await matching(rule));
  const all = matched.flat();

  let going: Leftover[] = [];
  const staying = new Map<string, Cleaning["staying"][number]>();
  for (const [i, { path, keep, days, overGb }] of rules.entries()) {
    const top = path.split("/")[0]!;
    if (overGb !== null) {
      const size = (await measure.of(top))?.bytes ?? 0;
      if (size - total(going.filter((thing) => holds(top, thing.path))) <= overGb * GB) continue;
    }
    const isOld = ({ changedAt }: Leftover) => now - changedAt >= Math.max(days * DAY, STILL_WARM_MS);
    const left = matched[i]!.filter((thing) => !going.some((gone) => holds(gone.path, thing.path)));
    const newestFirst = left.filter((thing) => !thing.strange).sort((a, b) => b.changedAt - a.changedAt);
    for (const { path, bytes, changedAt, why } of [...newestFirst.slice(keep), ...left.filter((thing) => thing.strange)].filter(isOld)) {
      // What has to stay according to another rule can't go together with the folder it's in either.
      const reason = why ?? all.find((other) => other.why && holds(path, other.path))?.why;
      if (reason) staying.set(path, { path, bytes, changedAt, why: reason });
      // Takes what's going already along, if that's inside.
      else going = [...going.filter((thing) => !holds(path, thing.path)), { path, bytes, changedAt }];
    }
  }
  if (!alsoFinds) return { going, staying: [...staying.values()], found: [] };

  const candidates = new Set<string>();
  for (const path of await ignoredThings(repoPath)) {
    // One level down where there are several things, or rules about them, so that it's "target/release" that is named and not "target".
    const inside = (await lstat(join(repoPath, path)).catch(() => null))?.isDirectory() ? await readdir(join(repoPath, path)).catch(() => []) : [];
    const goDeeper = inside.length > 1 || (inside.length && rules.some((rule) => rule.path !== path && holds(path, rule.path)));
    for (const one of goDeeper ? inside.map((name) => `${path}/${name}`) : [path]) candidates.add(one);
  }
  const unknown = [...candidates].filter((path) => !path.includes("*") && !pathProblem(path) && !all.some((thing) => overlap(thing.path, path)));
  const found = (await judge(unknown, false))
    .filter(({ bytes, changedAt, why }) => !why && bytes >= BIG && now - changedAt >= OLD_MS)
    .map(({ path, bytes, changedAt }) => ({ path, bytes, changedAt }))
    .sort((a, b) => b.bytes - a.bytes);
  return { going, staying: [...staying.values()], found };
}

const lastPart = (path: string) => path.slice(path.lastIndexOf("/") + 1);
