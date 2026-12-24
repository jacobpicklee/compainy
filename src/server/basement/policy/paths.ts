// Comparing paths, without looking at the disk.

/**
 * One spelling for every way to write the same name. The Mac's disk (APFS) takes "keychains",
 * "KEYCHAINS" and even ".ßh" (for ".ssh") as the same file, and so has every list of what is
 * forbidden. Upper case first, because only that turns "ß" into "SS".
 */
export const fold = (text: string) => text.normalize("NFD").toUpperCase().toLowerCase().normalize("NFC");

/** "~/x" in the home folder; any other path stays as it is. */
export const expandHome = (path: string, home: string) => (path.startsWith("~/") ? home + path.slice(1) : path);
/** The other way round, to show it. */
export const tilde = (path: string, home: string) => (isIn(path, home) ? `~${path.slice(home.length)}` : path);

/** It is this folder, or in it. Exactly as written: for what is allowed. */
export const isIn = (path: string, folder: string) => path === folder || path.startsWith(`${folder}/`);
/** The same for every spelling: for what is forbidden. */
export const isInAnySpelling = (path: string, folder: string) => isIn(fold(path), fold(folder));
/** It holds this folder somewhere below it. */
export const holds = (path: string, folder: string) => fold(path) !== fold(folder) && isInAnySpelling(folder, path);

/** What is wrong with a path somebody gave, or null. Only whole, plain paths: "/…" or "~/…". */
export function pathProblem(path: string): string | null {
  const bytes = Buffer.byteLength(path);
  if (bytes < 2 || bytes > 1024) return "a path has 2 to 1024 bytes.";
  if (!path.startsWith("/") && !path.startsWith("~/")) return "a path starts with / or ~/.";
  if (path.endsWith("/")) return "a path has no slash at the end.";
  const names = path.slice(path.indexOf("/") + 1).split("/");
  if (names.includes("..")) return "a path has no “..” in it.";
  if (names.some((name) => name === "" || name === ".")) return "a path has no empty part and no “.” in it.";
  return null;
}

/** In the owner's Trash, or in their Trash on another disk. */
export function isInTrash(path: string, home: string): boolean {
  const trash = `${home}/.Trash`;
  if (path !== trash && isIn(path, trash)) return true;
  return /^\/Volumes\/[^/]+\/\.Trashes\/[^/]+\/./.test(path);
}

/**
 * Compares a path with a pattern of the forbidden list, where `*` stands for any part of one
 * name. `in`: it is that, or in it. `holds`: it is a folder with that somewhere below it.
 */
export function comparePattern(pattern: string, path: string): "in" | "holds" | null {
  const want = fold(pattern).split("/").slice(1), names = fold(path).split("/").slice(1);
  const same = want.slice(0, names.length).every((part, i) => nameMatches(part, names[i]!));
  if (!same) return null;
  return names.length < want.length ? "holds" : "in";
}

const nameMatches = (pattern: string, name: string) =>
  pattern.includes("*") ? new RegExp(`^${pattern.split("*").map((part) => part.replace(/[\\^$.|?+()[\]{}]/g, "\\$&")).join(".*")}$`, "su").test(name) : pattern === name;
