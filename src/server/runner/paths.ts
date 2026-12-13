// Decides whether a file tool may touch a path. Everything is resolved here, on
// disk, so the answer is about the file that will really be opened.
import { lstatSync, readlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { contains, isCredential } from "./credentials.ts";

export type PathCheck =
  | { ok: true; /** The real file, with no links left in it. */ path: string }
  | { ok: false; reason: string };

const MAX_LINKS = 40;
const OUTSIDE = "That path is outside your working folder. Use a path inside it.";
const GIT = "The .git folder is off limits. The office handles git for you.";

/** `alsoRead` are folders outside the working folder that are open to reading. */
export function checkPath(cwd: string, input: unknown, alsoRead: string[] = []): PathCheck {
  if (typeof input !== "string" || input === "") return deny("Give a path inside your working folder.");
  if (input.includes("\0")) return deny("That path is not valid.");

  const root = realpathSync(cwd);
  const wanted = resolve(cwd, expandHome(input));
  // A `..` after a link means something different to the shell than to the tool
  // that opens the file, so refuse .git in the path as written as well.
  if (mentionsGit(wanted.startsWith(cwd + sep) ? relative(cwd, wanted) : wanted)) return deny(GIT);

  const real = followLinks(wanted);
  if (real === null) return deny("That path has too many links in it, or cannot be read.");
  if (mentionsGit(real)) return deny(GIT);
  if (contains(root, real)) return { ok: true, path: real };
  if (!alsoRead.some((folder) => contains(realOrSelf(folder), real))) return deny(OUTSIDE);
  if (isCredential(homedir(), real)) return deny("That file may hold credentials, so it is off limits.");
  return { ok: true, path: real };
}

/** For opening a file, as opposed to searching a folder. */
export function checkFile(cwd: string, input: unknown, alsoRead: string[] = []): PathCheck {
  const check = checkPath(cwd, input, alsoRead);
  if (!check.ok) return check;
  const stat = lstat(check.path);
  // Opening a pipe or a device could block forever.
  if (stat && !stat.isDirectory() && !stat.isFile()) return deny("That is not a regular file.");
  return check;
}

/** Glob patterns and filters may only look down from the folder they search. */
export function checkPattern(pattern: unknown): string | null {
  if (pattern === undefined || pattern === null) return null;
  if (typeof pattern !== "string") return "Give the pattern as text.";
  if (isAbsolute(pattern) || pattern.startsWith("~")) {
    return "Use a pattern relative to your working folder, such as src/**/*.ts.";
  }
  const plain = pattern.replace(/[\\[\]{},!]/g, "");
  if (plain.includes("..") || pattern.includes("..")) return "Patterns can't contain `..`.";
  if (/\.git(?![\w-])/i.test(plain)) return GIT;
  return null;
}

/** How a path is shown to the owner. Never reveals anything outside the folder. */
export function displayPath(cwd: string, path: unknown): string {
  if (typeof path !== "string" || path === "") return "a file";
  const wanted = resolve(cwd, expandHome(path));
  for (const root of [cwd, realOrSelf(cwd)]) {
    if (!contains(root, wanted)) continue;
    const rest = relative(root, wanted).replace(/[\x00-\x1f\x7f]/g, " ");
    return rest === "" ? "the project folder" : rest.length > 80 ? `…${rest.slice(-79)}` : rest;
  }
  return "a file outside the project";
}

function expandHome(path: string): string {
  if (path === "~") return homedir();
  return path.startsWith("~/") ? join(homedir(), path.slice(2)) : path;
}

function mentionsGit(path: string): boolean {
  return path.split(sep).some((part) => part.toLowerCase() === ".git");
}

/**
 * Like realpath, but also works when the target does not exist yet. realpath
 * alone would miss a link that points at a missing file, which writing creates.
 */
function followLinks(path: string): string | null {
  let links = 0;
  let done: string = sep;
  let rest = path.split(sep).filter(Boolean);
  while (rest.length > 0) {
    const part = rest.shift()!;
    if (part === ".") continue;
    if (part === "..") {
      done = dirname(done);
      continue;
    }
    const next = join(done, part);
    let target: string;
    try {
      if (!lstatSync(next).isSymbolicLink()) {
        done = next;
        continue;
      }
      target = readlinkSync(next);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") return null;
      done = next;
      continue;
    }
    if (++links > MAX_LINKS) return null;
    if (isAbsolute(target)) done = sep;
    rest = [...target.split(sep).filter(Boolean), ...rest];
  }
  // Settles the spelling on a disk that ignores case.
  return realOrSelf(done);
}

function realOrSelf(path: string): string {
  try {
    return realpathSync.native(path);
  } catch {
    return path;
  }
}

function lstat(path: string) {
  try {
    return lstatSync(path);
  } catch {
    return null;
  }
}

function deny(reason: string): PathCheck {
  return { ok: false, reason };
}
