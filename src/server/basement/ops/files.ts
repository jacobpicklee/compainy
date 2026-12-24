// Which file is it, and is it still the same one? What is recorded when something is proposed,
// and checked again right before it is done. The disk ignores case, so refusals do too.
import { createHash } from "node:crypto";
import { lstatSync, readlinkSync, statSync } from "node:fs";
import { basename, dirname, isAbsolute, join, normalize, sep } from "node:path";
import type { Walker } from "../storage/walker.ts";
import { readSmall } from "./plist.ts";
import { leafName, realPath } from "./system.ts";

/** Kept in the journal, so everything in it survives JSON: numbers that can be too big are text. */
export interface Seen {
  /** With links resolved and as written on the disk. For a link, the link's own path. */
  path: string;
  dev: string;
  ino: string;
  type: "file" | "folder" | "link" | "other";
  size: number;
  mtimeNs: string;
  uid: number;
  mode: number;
  /** What it takes on the disk. For a folder everything in it, once measured. */
  bytes: number;
  /** For a measured folder: how many files and folders are in it. Null when it wasn't, or not in time. */
  entries: number | null;
  /** Where a link points. */
  link: string | null;
}

/** Null when nothing is there, or it can't be read. */
export function look(path: string): Seen | null {
  try {
    const stat = lstatSync(path, { bigint: true });
    const type = stat.isFile() ? "file" : stat.isDirectory() ? "folder" : stat.isSymbolicLink() ? "link" : "other";
    return {
      path,
      dev: String(stat.dev),
      ino: String(stat.ino),
      type,
      size: Number(stat.size),
      mtimeNs: String(stat.mtimeNs),
      uid: Number(stat.uid),
      mode: Number(stat.mode),
      bytes: type === "folder" ? 0 : Number(stat.blocks) * 512,
      entries: null,
      link: type === "link" ? readlinkSync(path) : null,
    };
  } catch {
    return null;
  }
}

export const exists = (path: string): boolean => {
  try {
    lstatSync(path);
    return true;
  } catch (error) {
    // Only a clear "no" counts as free: something unreadable may well be there.
    return (error as { code?: string }).code !== "ENOENT" && (error as { code?: string }).code !== "ENOTDIR";
  }
};

export const isFolder = (path: string): boolean => {
  try {
    return statSync(path).isDirectory();
  } catch {
    return false;
  }
};

/** A rename keeps these, so they say it is the very same thing in another place. */
export const sameThing = (a: Pick<Seen, "dev" | "ino">, b: Pick<Seen, "dev" | "ino"> | null): boolean =>
  b !== null && a.dev === b.dev && a.ino === b.ino;

export async function measured(seen: Seen, walker: Walker, budgetMs: number): Promise<Seen> {
  if (seen.type !== "folder") return seen;
  const found = await walker.measure(seen.path, { budgetMs });
  return { ...seen, bytes: found.bytes, entries: found.partial || found.denied ? null : found.files + found.folders };
}

/** 4 KB of slack, so a small folder isn't refused for one more file. */
export const grew = (was: number, now: number, share: number): boolean => now > was * (1 + share) + 4096;

/**
 * The path with every folder's links resolved, but not a link at its end: that link is the thing
 * itself. Null when the folder it is in doesn't exist.
 */
export function canonical(path: string): string | null {
  if (!isAbsolute(path) || path.includes("\0")) return null;
  const clean = trimmed(path);
  if (clean === sep) return sep;
  const folder = realPath(dirname(clean));
  if (!folder || !isFolder(folder)) return null;
  const name = basename(clean);
  // Only another case is taken over: the top of a volume tells the volume's name instead.
  const real = leafName(join(folder, name));
  return join(folder, real && fold(real) === fold(name) ? real : name);
}

const trimmed = (path: string): string => {
  const clean = normalize(path);
  return clean.length > 1 && clean.endsWith(sep) ? clean.slice(0, -1) : clean;
};

/** A folder with links resolved, or as it was given when it isn't there. */
export const realFolder = (path: string): string => realPath(path) ?? trimmed(path);

export const within = (path: string, folder: string): boolean => path === folder || path.startsWith(folder === sep ? sep : `${folder}${sep}`);
const fold = (path: string): string => path.normalize("NFC").toLowerCase();
/** For refusals: a name that differs only in case is the same folder on this disk. */
export const withinFold = (path: string, folder: string): boolean => within(fold(path), fold(folder));

/** Why it isn't the thing that was recorded any more, or null when it is. */
export async function changed(was: Seen, walker: Walker): Promise<string | null> {
  const path = canonical(was.path);
  if (path === null) return "the folder it was in is gone";
  if (path !== was.path) return "its path leads somewhere else now";
  const now = look(was.path);
  if (!now) return exists(was.path) ? "it can't be read" : "it is gone";
  if (!sameThing(was, now)) return "something else is at that path now";
  if (now.type !== was.type) return "it is another kind of file now";
  if (now.uid !== was.uid) return "it belongs to someone else now";
  if (now.mode !== was.mode) return "its permissions changed";
  if (now.mtimeNs !== was.mtimeNs) return "it was changed since";
  if (now.type !== "folder" && now.size !== was.size) return "its size changed";
  if (now.link !== was.link) return "the link points somewhere else now";
  if (now.type === "folder" && was.entries !== null) {
    const { bytes, entries } = await measured(now, walker, 2_000);
    if (entries !== null && (grew(was.bytes, bytes, 0.05) || entries > was.entries * 1.05 + 1)) return "more was put into it since";
  }
  return null;
}

/** Of a file up to 64 MB that this user can read, or null. */
export function sha256(path: string): string | null {
  try {
    return createHash("sha256").update(readSmall(path, 64 << 20)).digest("hex");
  } catch {
    return null;
  }
}

// ---- Never touched ----------------------------------------------------------------------------

const SECRET = new Set(
  [
    "Mail", "Messages", "Safari", "Keychains", ".ssh", ".gnupg", "1Password", "1Password 7", "Bitwarden", "KeePassXC", "LastPass",
    "Dashlane", "com.agilebits.onepassword4", "2BUA8C4S2C.com.1password", "Mobile Documents", "CloudStorage",
  ].map(fold),
);

/** Mail, messages, passwords, keys and cloud folders: never read, cleaned or moved. */
export const sensitive = (path: string): boolean =>
  fold(normalize(path)).split(sep).some((part) => SECRET.has(part) || part.startsWith(".env"));

/** The folders a scan never goes into. */
export const skipped = (home: string): string[] => {
  const library = join(home, "Library");
  return [
    ...["Mail", "Messages", "Safari", "Keychains", "Mobile Documents", "CloudStorage"].map((name) => join(library, name)),
    ...["1Password", "Bitwarden", "Google/Chrome", "Firefox/Profiles", "BraveSoftware"].map((name) => join(library, "Application Support", name)),
    join(library, "Group Containers", "2BUA8C4S2C.com.1password"),
    join(home, ".ssh"),
    join(home, ".gnupg"),
  ];
};
