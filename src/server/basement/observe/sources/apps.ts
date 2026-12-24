// The installed apps: which there are, since when they weren't used, and who signed them.
import { readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import { size } from "../headline.ts";
import type { Item } from "../../store.ts";
import { every, type Look, type Source } from "../inventory.ts";
import { readPlist, string } from "../plist.ts";
import { type Row, row } from "./hardware.ts";

export type App = Item & {
  name: string;
  bundleId: string;
  version: string;
  path: string;
  /** Apple's own, which come with macOS. */
  system: boolean;
  /** Who signed it. Empty when nobody known did. */
  team: string;
  /** What the signature was read from, so it's read once for each version. */
  signedAt: number;
  bytes: number;
  lastUsed: number | null;
};

const MOST = 4000;
const system = (path: string) => /^\/(System|Library\/Apple|usr)\//.test(path);

/** Apps in a folder and the folders in it, but never inside another app. */
export async function appsIn(folder: string, depth: number): Promise<string[]> {
  let left = MOST;
  const walk = async (path: string, deeper: number): Promise<string[]> => {
    const entries = await readdir(path, { withFileTypes: true }).catch(() => []);
    left -= entries.length;
    const folders = entries.filter((entry) => entry.isDirectory());
    const found = folders.filter(({ name }) => name.endsWith(".app")).map(({ name }) => join(path, name));
    if (deeper <= 1) return found;
    for (const { name } of folders) if (left > 0 && !name.endsWith(".app") && !name.startsWith(".")) found.push(...(await walk(join(path, name), deeper - 1)));
    return found;
  };
  return walk(folder, depth);
}

/** What Spotlight knows and the folders don't show. Not what's inside other apps, in the Trash or part of a developer tool. */
const elsewhere = (out: string) =>
  out.split("\n").filter((path) => path.endsWith(".app") && !/\.app\/|\/\.Trash\/|\/Contents\/|\.framework\/|\.AppBundle\/|\/Library\/Developer\/|^\/private\/|\/node_modules\/|\/\.t3\/|\/\.compainy\//.test(path) && (!system(path) || path.startsWith("/System/Applications/")));

async function discover({ run }: Look, home: string): Promise<string[]> {
  const support = join(home, "Library", "Application Support");
  const folders: [string, number][] = [
    ["/Applications", 2],
    [join(home, "Applications"), 2],
    ["/System/Applications", 2],
    ["/Users/Shared", 4],
    // Some launchers keep their games there.
    [support, 2],
    [join(support, "Steam", "steamapps", "common"), 4],
  ];
  const found = await Promise.all(folders.map(([folder, depth]) => appsIn(folder, depth)));
  const { out } = await run(["/usr/bin/mdfind", 'kMDItemContentType == "com.apple.application-bundle"']);
  return [...new Set([...found.flat(), ...elsewhere(out)])].sort();
}

async function teamOf({ run }: Look, path: string): Promise<string | null> {
  const { code, error } = await run(["/usr/bin/codesign", "-dvv", path]);
  if (code === null) return null;
  return /^Authority=(.+)$/m.exec(error)?.[1]?.replace(/^Developer ID Application: /, "").trim() ?? "";
}

/** Asks Spotlight about all of them at once. */
async function spotlight({ run }: Look, paths: string[]): Promise<{ bytes: number; lastUsed: number | null }[]> {
  if (!paths.length) return [];
  const { code, out } = await run(["/usr/bin/mdls", "-raw", "-name", "kMDItemLastUsedDate", "-name", "kMDItemPhysicalSize", ...paths], { timeout: 15_000 });
  const values = code === 0 ? out.split("\0") : [];
  return paths.map((_, i) => ({ lastUsed: Date.parse((values[i * 2] ?? "").replace(/^(\S+) (\S+) ([+-]\d{4})$/, "$1T$2$3")) || null, bytes: Number(values[i * 2 + 1]) || 0 }));
}

export const apps = (home = homedir()): Source<App> => ({
  id: "apps",
  part: "drawers",
  every: every.days(1),
  timeout: 90_000,
  watch: ["/Applications", join(home, "Applications")],
  passing: ["lastUsed", "bytes", "signedAt"],
  async look(look) {
    const before = new Map(look.last<App>("apps").map((app) => [app.path, app]));
    const paths = await discover(look, home);
    const about = await spotlight(look, paths);
    const found: App[] = [];
    for (const [i, path] of paths.entries()) {
      const info = await readPlist(join(path, "Contents", "Info.plist"));
      if (!info) continue;
      const bundleId = string(info.CFBundleIdentifier);
      const own = system(path) || bundleId.startsWith("com.apple.");
      const signedAt = await stat(join(path, "Contents", "_CodeSignature", "CodeResources")).then(({ mtimeMs }) => mtimeMs, () => 0);
      const known = before.get(path);
      const team = own ? "Apple" : known && known.signedAt === signedAt ? known.team : await teamOf(look, path);
      const name = string(info.CFBundleDisplayName) || string(info.CFBundleName) || basename(path, ".app");
      // Without an answer, the signature is read again next time.
      found.push({ key: path, name, bundleId, version: string(info.CFBundleShortVersionString), path, system: own, team: team ?? known?.team ?? "", signedAt: team === null ? -1 : signedAt, ...about[i]! });
    }
    return found;
  },
  tell(kind, app, before) {
    if (app.system) return null;
    if (kind !== "changed") return `App ${kind === "added" ? "installed" : "removed"}: ${app.name}${app.version && ` ${app.version}`}`;
    // The same app from somebody else can be a trap.
    if (before!.team && before!.team !== app.team) return `${app.name} is now signed by ${app.team || "nobody"}, not ${before!.team}`;
    return before!.version === app.version ? null : `App updated: ${app.name} ${before!.version} to ${app.version}`;
  },
});

const UNUSED = 90 * 24 * 60 * 60_000;
const date = (at: number) => new Date(at).toLocaleDateString("en-US", { year: "numeric", month: "short", day: "numeric" });

/** A summary first, then every app that didn't come with macOS. */
export function appRows(all: App[], now: number): Row[] {
  const own = all.filter(({ system }) => !system).sort((a, b) => a.name.localeCompare(b.name));
  const unused = own.filter(({ lastUsed }) => lastUsed !== null && now - lastUsed > UNUSED);
  const unsigned = own.filter(({ team }) => !team);
  const names = (apps: App[]) => apps.map(({ name }) => name).join(", ");
  const together = (apps: App[]) => size(apps.reduce((sum, { bytes }) => sum + bytes, 0));
  return [
    row("Installed", `${own.length} apps, ${together(own)}`),
    row("Unused for 90 days", unused.length ? `${unused.length} apps, ${together(unused)}` : "None", { note: names(unused) }),
    row("Not signed by anybody known", unsigned.length ? String(unsigned.length) : "None", { note: names(unsigned), bad: unsigned.length > 0 }),
    ...own.map(({ key, name, version, bytes, lastUsed }) => row(name, [version, bytes && size(bytes)].filter(Boolean).join(", "), { note: lastUsed ? `Last used ${date(lastUsed)}` : "", key })),
  ];
}
