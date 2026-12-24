// The only commands that ever run as root. Each is made here from checked parts, and checked
// again as a whole right before sudo gets it. There is no shell, so nothing in a name can become
// a command.
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { isCageId } from "./cage.ts";
import { withinFold, within } from "./files.ts";

const LAUNCHCTL = "/bin/launchctl";
const MKDIR = "/bin/mkdir";
const MV = "/bin/mv";
const KILL = "/bin/kill";
const TMUTIL = "/usr/bin/tmutil";
const SFLTOOL = "/usr/bin/sfltool";
const DSCACHEUTIL = "/usr/bin/dscacheutil";
const KILLALL = "/usr/bin/killall";

export const stopService = (label: string) => [LAUNCHCTL, "bootout", `system/${label}`];
export const startService = (plist: string) => [LAUNCHCTL, "bootstrap", "system", plist];
export const makeFolders = (...folders: string[]) => [MKDIR, "-p", ...folders];
/** Never over something else (`-n`), but then it says nothing: look afterwards. */
export const move = (from: string, to: string) => [MV, "-n", from, to];
export const deleteSnapshots = (date: string) => [TMUTIL, "deletelocalsnapshots", date];
export const signalProcess = (pid: number, signal: string) => [KILL, "-s", signal, String(pid)];
export const DUMP_BACKGROUND_ITEMS = [SFLTOOL, "dumpbtm"];
export const FLUSH_DNS = [
  [DSCACHEUTIL, "-flushcache"],
  [KILLALL, "-HUP", "mDNSResponder"],
];

/** A service of somebody else than Apple. */
export const isServiceLabel = (label: string): boolean => /^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/.test(label) && !/^com\.apple\./i.test(label);
const SNAPSHOT = /^com\.apple\.TimeMachine\.(\d{4}-\d{2}-\d{2}-\d{6})\.local$/;
/** The date in a snapshot's name. Never a mount point: tmutil would delete all of that disk's. */
export const snapshotDate = (name: string): string | null => SNAPSHOT.exec(name)?.[1] ?? null;

/** Where admin actions may take things from, and put them back. */
const LIBRARY_FOLDERS = ["Application Support", "Caches", "Preferences", "LaunchAgents", "LaunchDaemons", "PrivilegedHelperTools", "Logs"];
/** What launchd runs from there, it runs as root or for everybody. */
const LAUNCHD_FOLDERS = ["LaunchDaemons", "LaunchAgents", "PrivilegedHelperTools"];
/** compAIny's own folder, and that of mac-commander, which the basement took over from. */
const OWN_FOLDERS = ["Application Support/compAIny", "Application Support/MacCommander"];

export const isCleanPath = (path: string): boolean => isAbsolute(path) && normalize(path) === path && !path.includes("\0") && !(path.length > 1 && path.endsWith("/"));

export interface AdminPaths {
  library: string;
  /** Root's cage. */
  cage: string;
}

/** Something inside one of the folders of /Library that may be moved, but never one of them itself. */
export const isMovable = (path: string, { library, cage }: AdminPaths): boolean =>
  isCleanPath(path) &&
  LIBRARY_FOLDERS.some((name) => within(path, join(library, name)) && path !== join(library, name)) &&
  ![...OWN_FOLDERS.map((name) => join(library, name)), cage].some((folder) => withinFold(path, folder) || withinFold(folder, path));

export const isLaunchdPath = (path: string, library: string): boolean => LAUNCHD_FOLDERS.some((name) => within(path, join(library, name)));
export const isDaemonPlist = (path: string, library: string): boolean => dirname(path) === join(library, "LaunchDaemons") && basename(path).endsWith(".plist");

/** In one of the cage's own folders, `<cage>/<id>/Library/...`. */
export function isCagePath(path: string, { cage }: AdminPaths): boolean {
  if (!isCleanPath(path) || !within(path, cage)) return false;
  const [id, library, ...rest] = path.slice(cage.length + 1).split("/");
  return isCageId(id ?? "") && library === "Library" && rest.length > 0;
}

/** Whether this is one of the commands above, with nothing in it that they wouldn't have. */
export function isAdminCommand(command: string[], paths: AdminPaths): boolean {
  if (command.some((part) => part.includes("\0"))) return false;
  const [program, ...args] = command;
  const [first = "", second = "", third = ""] = args;
  switch (program) {
    case LAUNCHCTL:
      if (first === "bootout") return args.length === 2 && second.startsWith("system/") && isServiceLabel(second.slice(7));
      return first === "bootstrap" && args.length === 3 && second === "system" && isCleanPath(third) && isDaemonPlist(third, paths.library);
    case MKDIR:
      return first === "-p" && args.length > 1 && args.slice(1).every((folder) => isCagePath(folder, paths));
    case MV:
      return first === "-n" && args.length === 3 && ((isMovable(second, paths) && isCagePath(third, paths)) || (isCagePath(second, paths) && isMovable(third, paths)));
    case TMUTIL:
      return first === "deletelocalsnapshots" && args.length === 2 && /^\d{4}-\d{2}-\d{2}-\d{6}$/.test(second);
    case KILL:
      return first === "-s" && args.length === 3 && (second === "TERM" || second === "KILL") && /^[1-9]\d{0,5}$/.test(third) && Number(third) > 1;
    case SFLTOOL:
    case DSCACHEUTIL:
    case KILLALL:
      return [DUMP_BACKGROUND_ITEMS, ...FLUSH_DNS].some((known) => JSON.stringify(known) === JSON.stringify(command));
  }
  return false;
}
