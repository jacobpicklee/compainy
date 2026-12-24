// Measures and empties folders. Everything here waits for the disk, and can wait forever when
// macOS asks a privacy question nobody sees, so it runs in a program of its own: worker.ts.
import { chmodSync, lchmodSync, lstatSync, readdirSync, rmdirSync, statSync, unlinkSync, type BigIntStats } from "node:fs";

export interface Measured {
  /** What it takes on the disk. Copies that share their space (APFS clones) are counted each. */
  bytes: number;
  files: number;
  folders: number;
  /** When anything in it last changed, or null when it's empty. */
  newest: number | null;
  /** The time ran out, so there is more. */
  partial: boolean;
  /** Folders that couldn't be read. */
  denied: number;
}

const MAX_DEPTH = 64;
const NEVER = new Set([".ssh", ".gnupg", "Keychains"]);
const code = (error: unknown) => (error as { code?: string }).code;

/** Links are never followed, and hard links counted once. */
export function measure(path: string, skip: string[], until: number): Measured {
  const found: Measured = { bytes: 0, files: 0, folders: 0, newest: null, partial: false, denied: 0 };
  const skips = new Set(skip);
  const linked = new Set<string>();
  let seen = 0;
  const count = (file: string) => {
    let stat;
    try {
      stat = lstatSync(file);
    } catch {
      return;
    }
    found.newest = Math.max(found.newest ?? 0, stat.mtimeMs);
    if (!stat.isFile()) return;
    if (stat.nlink > 1) {
      const id = `${stat.dev}:${stat.ino}`;
      if (linked.has(id)) return;
      linked.add(id);
    }
    found.files++;
    found.bytes += stat.blocks * 512;
  };
  const enter = (folder: string, depth: number) => {
    if (depth > MAX_DEPTH) return void (found.partial = true);
    let entries;
    try {
      entries = readdirSync(folder, { withFileTypes: true });
    } catch (error) {
      if (code(error) === "EPERM" || code(error) === "EACCES") found.denied++;
      return;
    }
    for (const entry of entries) {
      if ((++seen & 255) === 0 && Date.now() > until) found.partial = true;
      if (found.partial) return;
      const child = `${folder}/${entry.name}`;
      if (!entry.isDirectory()) count(child);
      else if (!NEVER.has(entry.name) && !skips.has(child)) {
        found.folders++;
        enter(child, depth + 1);
      }
    }
  };
  const root = lstatSync(path);
  if (root.isDirectory()) enter(path, 0);
  else if (root.isFile()) count(path);
  return found;
}

export interface Emptied {
  removed: number;
  /** The first thing that went wrong. The rest is removed all the same. */
  error: string | null;
}

/**
 * Removes what is in a folder and leaves the folder. It stands in each folder while it empties it
 * and checks that it is the one it meant, so a link put in the way can't lead it elsewhere: names
 * are only ever looked up in the folder it stands in. Changes the folder of the whole program,
 * which is why this can't run in the server.
 */
export function empty(path: string, dev: string, ino: string): Emptied {
  const result: Emptied = { removed: 0, error: null };
  const here = () => statSync(".", { bigint: true });
  const is = (stat: BigIntStats, other: { dev: bigint; ino: bigint }) => stat.dev === other.dev && stat.ino === other.ino;
  const fail = (what: string) => void (result.error ??= what);
  /** A cache can have folders that nobody may write to. They are the owner's all the same. */
  const allowed = (work: () => void) => {
    try {
      work();
    } catch (error) {
      if (code(error) === "ENOENT") return;
      if (code(error) !== "EACCES" && code(error) !== "EPERM") throw error;
      chmodSync(".", 0o700);
      work();
    }
  };
  const clear = (me: { dev: bigint; ino: bigint }, depth: number) => {
    if (depth > 256) return fail("It is nested too deep.");
    for (const name of readdirSync(".")) {
      let stat: BigIntStats;
      try {
        stat = lstatSync(name, { bigint: true });
      } catch {
        continue;
      }
      try {
        if (!stat.isDirectory()) {
          allowed(() => unlinkSync(name));
          result.removed++;
          continue;
        }
        if (stat.dev !== me.dev) {
          fail("Another disk is mounted in it.");
          continue;
        }
        if (!(Number(stat.mode) & 0o100) || !(Number(stat.mode) & 0o400)) lchmodSync(name, 0o700);
        process.chdir(name);
      } catch (error) {
        fail(String(code(error) ?? error));
        continue;
      }
      if (is(here(), stat)) {
        try {
          clear(stat, depth + 1);
        } catch (error) {
          if (error instanceof Moved) throw error;
          fail(String(code(error) ?? error));
        }
        process.chdir("..");
        // Somebody moved the folder meanwhile, so ".." is another one.
        if (!is(here(), me)) throw new Moved();
      } else {
        // It was swapped for something else, and nothing says how to get back from there.
        throw new Moved();
      }
      try {
        allowed(() => rmdirSync(name));
        result.removed++;
      } catch (error) {
        fail(String(code(error) ?? error));
      }
    }
  };
  process.chdir(path);
  try {
    const me = here();
    if (String(me.dev) !== dev || String(me.ino) !== ino) throw new Moved();
    clear(me, 0);
  } catch (error) {
    result.error = error instanceof Moved ? "A folder was moved or swapped meanwhile, so it stopped." : String(code(error) ?? error);
  } finally {
    process.chdir("/");
  }
  return result;
}

class Moved extends Error {}
