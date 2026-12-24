// The apps that are installed, to tell whose the rest is: what no installed app owns is left over.
import { existsSync, readdirSync, statSync } from "node:fs";
import { basename, join } from "node:path";
import type { MacHelper } from "../helper/index.ts";
import { readPlist, textOf } from "../ops/plist.ts";

export interface InstalledApp {
  name: string;
  path: string;
  bundleId: string;
  team: string | null;
  /** Part of macOS, or Apple's. */
  system: boolean;
}

/** Without case, spaces and dots, so "Battle.net" and "BattleNet.app" are the same. */
export const plain = (name: string): string => name.toLowerCase().replace(/\.app$/, "").replace(/[ \-_.]/g, "");

/** The maker's part of an id: `com.spotify` of `com.spotify.client`. */
export function vendorOf(id: string): string | null {
  const parts = id.toLowerCase().split(".");
  return parts.length < 3 ? null : `${parts[0]}.${parts[1]}`;
}

/** The installed app of this team or this maker, if there is one. */
export const ownerOf = (apps: InstalledApp[], team: string | null, vendor: string | null): InstalledApp | null =>
  apps.find((app) => {
    const id = app.bundleId.toLowerCase();
    return (team !== null && app.team === team) || (vendor !== null && (id === vendor || id.startsWith(`${vendor}.`)));
  }) ?? null;

/** Whether a file has its owner's id, its maker's, or its app's name in its own name. */
export function isNamedAfter(path: string, owner: string, name: string): boolean {
  const file = basename(path).toLowerCase();
  const vendor = vendorOf(owner);
  return (owner !== "" && file.includes(owner.toLowerCase())) || (vendor !== null && file.includes(vendor)) || (plain(name).length >= 3 && plain(file).includes(plain(name)));
}

/** Apps in a folder and the folders in it, but not in other apps. */
export function appsIn(folder: string, depth: number, found = new Set<string>()): Set<string> {
  let left = 4000;
  const look = (at: string, level: number) => {
    let entries;
    try {
      entries = readdirSync(at, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (left-- <= 0) return;
      const path = join(at, entry.name);
      if (entry.name.endsWith(".app")) {
        if (entry.isDirectory()) found.add(path);
      } else if (entry.isDirectory() && level < depth && !entry.name.startsWith(".")) look(path, level + 1);
    }
  };
  look(folder, 1);
  return found;
}

const isSystem = (path: string) => /^\/(System|Library\/Apple|usr)\//.test(path);

async function spotlight(): Promise<string[]> {
  const child = Bun.spawn(["/usr/bin/mdfind", 'kMDItemContentType == "com.apple.application-bundle"'], { stdin: "ignore", stdout: "pipe", stderr: "ignore", timeout: 10_000 });
  const inside = /\.app\/|\.framework\/|\.AppBundle\/|\/\.Trash\/|\/Contents\/|\/Library\/Developer\//;
  return (await new Response(child.stdout).text()).split("\n").filter((path) => path.endsWith(".app") && !path.startsWith("/private/") && !inside.test(path) && (!isSystem(path) || path.startsWith("/System/Applications/")));
}

/** Who signed an app, kept until the app changes. */
export class AppFinder {
  private teams = new Map<string, { changed: number; team: string | null }>();

  constructor(
    private home: string,
    private helper: Pick<MacHelper, "signer">,
  ) {}

  /** Looks now, so an app that came back a moment ago is found. */
  async all(): Promise<InstalledApp[]> {
    const support = join(this.home, "Library/Application Support");
    const paths = new Set<string>();
    for (const [folder, depth] of [["/Applications", 2], [join(this.home, "Applications"), 2], ["/System/Applications", 2], ["/Users/Shared", 4], [join(support, "Steam/steamapps/common"), 4], [join(support, "Jagex Launcher/Games"), 4]] as const) {
      appsIn(folder, depth, paths);
    }
    // Some launchers keep the game itself in their data folder.
    try {
      for (const entry of readdirSync(support, { withFileTypes: true })) if (entry.isDirectory()) appsIn(join(support, entry.name), 1, paths);
    } catch {
      // Nothing there.
    }
    for (const path of await spotlight()) paths.add(path);
    const apps: InstalledApp[] = [];
    for (const path of [...paths].sort()) {
      const plist = readPlist(join(path, "Contents/Info.plist")) ?? (existsSync(path) ? {} : null);
      if (!plist) continue;
      const bundleId = textOf(plist.CFBundleIdentifier);
      const system = isSystem(path) || bundleId.startsWith("com.apple.");
      const name = textOf(plist.CFBundleDisplayName) || textOf(plist.CFBundleName) || basename(path, ".app");
      apps.push({ name, path, bundleId, system, team: system ? null : await this.team(path) });
    }
    if (apps.length === 0) throw new Error("No installed app was found, so it can't be told what is left over.");
    return apps;
  }

  private async team(path: string): Promise<string | null> {
    let changed = 0;
    for (const file of ["Contents/_CodeSignature/CodeResources", "Contents/Info.plist"]) {
      changed ||= statSync(join(path, file), { throwIfNoEntry: false })?.mtimeMs ?? 0;
    }
    const known = this.teams.get(path);
    if (known && known.changed === changed) return known.team;
    const { team } = await this.helper.signer(path);
    this.teams.set(path, { changed, team });
    return team;
  }
}
