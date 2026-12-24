// Finds what uninstalled apps left behind. It works with clues, and says how sure it is: only what
// is likely enough is offered, and never by itself. Ported from mac-commander
// (internal/inventory/leftovers.go), with its fixtures.
import { createHash } from "node:crypto";
import { lstatSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { readSmall } from "../ops/plist.ts";
import { DAY } from "../ops/words.ts";
import type { Walker } from "./walker.ts";
import { appsIn, plain, vendorOf, type InstalledApp } from "./apps.ts";

export interface Leftover {
  id: string;
  kind: "support" | "cache" | "container" | "group" | "game library" | "game data" | "dev cache";
  /** Its bundle id, or its name when that's all there is. */
  owner: string;
  name: string;
  paths: string[];
  /** What each path takes, in the same order. */
  sizes: number[];
  bytes: number;
  sure: "high" | "medium" | "low";
  score: number;
  /** Why it is thought to be left over. */
  evidence: string[];
  /** Only caches, so it would come back by itself. */
  regenerable: boolean;
  /** May hold documents, profiles or saved games. */
  userData: boolean;
  /** In /Library: needs the admin password. */
  root: boolean;
  /** When something in it last changed. */
  newest: number | null;
}

/** What else is on this Mac. Tests make it up. */
export interface Surroundings {
  home: string;
  /** `/Library`. */
  library: string;
  shared: string[];
  appFolders: string[];
  now: number;
  apps: InstalledApp[];
  /** Names of command line tools: they keep their settings in the same folders. */
  tools: string[];
  /** Names of projects on this Mac. */
  projects: string[];
  /** Installer packages that list apps, and whether all those are gone. */
  receipts: { id: string; appsGone: boolean }[];
  /** Startup items whose program is missing. */
  brokenStartup: string[];
  /** The programs that run now, by path. */
  running: string[];
  xcode: boolean;
}

/** `unsure`: not all of it could be looked at, so `newest` says little. */
export type Measure = (path: string) => Promise<{ bytes: number; newest: number | null; unsure: boolean }>;

/** Touched this recently means somebody still uses it. */
const RECENT = 14 * DAY;

const names = (list: string) => new Set(list.split(" "));
const APPLE = names(
  "addressbook callhistorydb callhistorytransactions clouddocs crashreporter dock facetime fileprovider icloud knowledge mobilesync syncservices diskimages animoji cloudkit geoservices familycircle differentialprivacy intelligenceflow homebrew garageband logic apple gamekit jetpackcache pfscenetaxonomydataindex metadata networkserviceproxy mediaanalysis fontregistry icloudmailagent assistant",
);
/** Parts that many apps share, so nobody can say whose they are. */
const SHARED_PARTS = names("cef jna sentry sentrycrash io.sentry com.crashlytics.data com.plausiblelabs.crashreporter.data com.google.keystone com.google.googleupdater");
/** Cleaned as caches of their own. */
const DEV_CACHES = names(
  "msplaywright pypoetry pip lima colima bytecodealliancewasmtime cargoxwin gobuild gopls yarn typescript nodegyp huggingface uv bun prettier electron vscodecpptools swiftpm",
);
/** The folder a game launcher keeps its library in, and the names its app can have. */
const LAUNCHERS: Record<string, string[]> = {
  steam: ["steam"],
  "jagex launcher": ["jagexlauncher"],
  "battle.net": ["battlenet", "blizzardbattlenet"],
  blizzard: ["battlenet", "blizzardbattlenet"],
  "riot games": ["riotclient", "riotclientservices", "leagueoflegends"],
  origin: ["origin"],
  "electronic arts": ["origin", "eadesktop", "eaapp", "ea"],
  curseforge: ["curseforge"],
  prismlauncher: ["prismlauncher"],
  polymc: ["polymc"],
};
const launchersOf = (name: string): string[] | null => (Object.hasOwn(LAUNCHERS, name.toLowerCase()) ? LAUNCHERS[name.toLowerCase()]! : null);
const TOP_LEVELS = names("com org net io dev app me ai ru co de fr uk jp tv so sh local");
const TEAM = /^([A-Z0-9]{10})\./;

function looksLikeId(name: string): boolean {
  if (name.includes("/") || !name.includes(".")) return false;
  const parts = name.split(".");
  const first = parts[0]!;
  if (TOP_LEVELS.has(first) && !name.includes(" ")) return true;
  // Like `unity.Klei.Oxygen Not Included`.
  return parts.length >= 3 && first.length >= 2 && first.length <= 6 && first === first.toLowerCase() && !/[ \-_]/.test(first);
}

/** Whether one name goes on where the other ends, such as Blender and BlenderMCP, but not Arc and Archive. */
export const continues = (short: string, long: string): boolean =>
  plain(short).length >= 5 && long.length > short.length && long.toLowerCase().startsWith(short.toLowerCase()) && !/[a-z]/.test(long[short.length]!);

function age(newest: number | null, now: number): [number, string] | null {
  const old = newest === null ? 0 : now - newest;
  if (old > 365 * DAY) return [3, "nothing in it changed for over a year"];
  if (old > 90 * DAY) return [2, "nothing in it changed for over 90 days"];
  if (old > 30 * DAY) return [1, "nothing in it changed for over 30 days"];
  return null;
}
export const sureness = (score: number): Leftover["sure"] => (score >= 6 ? "high" : score >= 3 ? "medium" : "low");

type Place = "support" | "cache" | "container" | "group" | "settings";

interface Find {
  path: string;
  place: Place;
  name: string;
  id: string | null;
  /** Finds with one in common belong to the same app. */
  words: string[];
  root: boolean;
  bytes: number;
  newest: number | null;
  /** Why it can't be more than "low". */
  doubt: string | null;
}

const list = (folder: string) => {
  try {
    return readdirSync(folder, { withFileTypes: true });
  } catch {
    return [];
  }
};

/** `look` lists the folders of apps, which macOS can hold up with a question nobody sees. */
export async function findLeftovers(mac: Surroundings, measure: Measure, look: Walker["list"]): Promise<Leftover[]> {
  const index = indexOf(mac.apps);
  const [tools, projects] = [new Set(mac.tools.map(plain)), new Set(mac.projects.map(plain))];

  /** Everything in a folder that no installed app, tool or project could own. */
  const search = async (folder: string, place: Place, { root = false, ending = "" } = {}): Promise<Find[]> =>
    ((await look(folder)) ?? []).flatMap((entry): Find[] => {
      if (entry.name.startsWith(".") || entry.name === "ByHost" || entry.link) return [];
      if (place === "settings" && ending && !entry.name.endsWith(ending)) return [];
      let name = ending && entry.name.endsWith(ending) ? entry.name.slice(0, -ending.length) : entry.name;
      const team = place === "group" ? (TEAM.exec(entry.name)?.[1] ?? null) : null;
      if (place === "group") name = name.replace(TEAM, "").replace(/^group\./, "");
      const id = looksLikeId(name) ? name : null;
      // Settings only count together with something else, and only when they name an app.
      if (place === "settings" && !id) return [];
      if (/^(group\.)?com\.apple\.|\.com\.apple\./i.test(entry.name) || /^com\.apple\./i.test(name) || APPLE.has(plain(name)) || APPLE.has(plain(entry.name))) return [];
      if (place === "support" && launchersOf(name)) return [];
      if (id ? index.hasId(id) || index.vendors.has(vendorOf(id) ?? "") : index.hasName(name)) return [];
      if (team && index.teams.has(team)) return [];
      if (place === "cache" && DEV_CACHES.has(plain(name))) return [];
      if (tools.has(plain(name)) || projects.has(plain(name))) return [];
      const path = join(folder, entry.name);
      if (mac.running.some((program) => program.startsWith(`${path}/`))) return [];
      const shared = SHARED_PARTS.has(name.toLowerCase()) || /^com\.(firebase|segment)\./i.test(name);
      const like = !id && name === name.toLowerCase() && !/[ .]/.test(name);
      const maker = id?.split(".");
      return [
        {
          path, place, name, id, root,
          words: [plain(name), ...(maker && maker.length >= 3 && maker[1]!.length >= 4 ? [plain(maker[1]!)] : [])],
          bytes: 0,
          newest: null,
          doubt: shared ? "a part that many apps share" : like ? "it may belong to a command line tool" : null,
        },
      ];
    });

  const library = join(mac.home, "Library");
  const finds = [
    ...(await search(join(library, "Application Support"), "support")),
    ...(await search(join(library, "Caches"), "cache")),
    ...(await search(join(library, "Containers"), "container")),
    ...(await search(join(library, "Group Containers"), "group")),
    ...(await search(join(library, "Preferences"), "settings", { ending: ".plist" })),
    ...(await search(join(library, "Saved Application State"), "settings", { ending: ".savedState" })),
    ...(await search(join(library, "HTTPStorages"), "settings")),
    ...(await search(join(library, "WebKit"), "settings")),
    ...(await search(join(mac.library, "Application Support"), "support", { root: true })),
  ];
  for (const find of finds) {
    const { unsure, ...size } = await measure(find.path);
    Object.assign(find, size);
    if (unsure) find.doubt = "not all of it could be looked at";
    if (find.newest !== null && mac.now - find.newest < RECENT) find.doubt = "it was used not long ago";
  }

  const found: Leftover[] = [];
  for (const group of together(finds)) {
    // Settings alone are too little to go by.
    if (group.every(({ place }) => place === "settings")) continue;
    const caches = group.filter(({ place }) => place === "cache" || place === "settings");
    const rest = group.filter((find) => !caches.includes(find));
    // By name alone, the caches are surer than what may be someone's profile, so they are judged apart.
    if (group.every(({ id }) => id === null) && caches.length > 0 && rest.length > 0) {
      found.push(judge(mac, group, caches));
      const data = judge(mac, group, rest);
      found.push(data.userData && data.sure === "high" ? { ...data, sure: "medium", evidence: [...data.evidence, "it may hold profiles or accounts"] } : data);
    } else found.push(judge(mac, group, group));
  }
  found.push(...(await gameLibraries(mac, measure)), ...(await gameData(mac, index, measure)), ...(await xcodeCaches(mac, measure)));
  const rank = { high: 0, medium: 1, low: 2 };
  return found.sort((a, b) => rank[a.sure] - rank[b.sure] || b.bytes - a.bytes);
}

function indexOf(apps: InstalledApp[]) {
  const ids = new Set(apps.map(({ bundleId }) => bundleId.toLowerCase()).filter(Boolean));
  const files = apps.map(({ path }) => basename(path, ".app"));
  const known = new Set([...apps.map(({ name }) => plain(name)), ...files.map(plain)]);
  return {
    teams: new Set(apps.flatMap(({ team }) => team ?? [])),
    // Not Apple's: `com.apple` would be the maker of half the Mac.
    vendors: new Set(apps.filter(({ system }) => !system).flatMap(({ bundleId }) => vendorOf(bundleId) ?? [])),
    /** This id, or one that is a part of it or has it as a part. */
    hasId: (id: string) => {
      const low = id.toLowerCase();
      return ids.has(low) || [...ids].some((other) => low.startsWith(`${other}.`) || other.startsWith(`${low}.`));
    },
    hasName: (name: string) => known.has(plain(name)) || files.some((file) => continues(name, file) || continues(file, name)),
  };
}

/** Puts together what has a word in common, also through a third. */
function together(finds: Find[]): Find[][] {
  let groups: { words: Set<string>; finds: Find[] }[] = [];
  for (const find of finds) {
    const mine = groups.filter(({ words }) => find.words.some((word) => words.has(word)));
    const joined = { words: new Set([...mine.flatMap(({ words }) => [...words]), ...find.words]), finds: [...mine.flatMap((group) => group.finds), find] };
    groups = [...groups.filter((group) => !mine.includes(group)), joined];
  }
  return groups.map((group) => group.finds);
}

const idFor = (kind: string, owner: string, paths: string[]) => `lo_${plain(kind)}_${plain(owner)}_${createHash("sha1").update(paths.join("\0")).digest("hex").slice(0, 10)}`;
const related = (a: string, b: string) => a.toLowerCase().startsWith(b.toLowerCase()) || b.toLowerCase().startsWith(a.toLowerCase());

/** Adds the clues up. `group` is everything of the app, `part` what this is about. */
function judge(mac: Surroundings, group: Find[], part: Find[]): Leftover {
  const sorted = [...part].sort((a, b) => (a.path < b.path ? -1 : 1));
  const biggest = part.reduce((most, find) => (find.bytes > most.bytes ? find : most));
  const id = part.find((find) => find.id)?.id ?? null;
  const owner = id ?? biggest.name;
  const newest = part.reduce<number | null>((last, find) => (find.newest !== null && find.newest > (last ?? 0) ? find.newest : last), null);
  const evidence: string[] = [];
  let score = 0;
  const clue = (points: number, why: string) => {
    score += points;
    evidence.push(why);
  };
  if (id) clue(3, `the app ${id} isn't installed`);
  else clue(1, `no installed app is called ${owner}`);
  clue(1, "no app on this Mac has that id or name");
  const receipt = mac.receipts.find((one) => one.appsGone && group.some((find) => find.id && related(one.id, find.id)));
  if (receipt) clue(2, `the package ${receipt.id} installed an app that is gone`);
  const places = new Set(group.map(({ place }) => place));
  if (places.size > 1) clue(Math.min(3, places.size - 1), `it is in ${places.size} places: ${[...places].sort().join(", ")}`);
  const broken = mac.brokenStartup.find((label) => group.some((find) => find.id && related(label, find.id)));
  if (broken) clue(2, `the startup item ${broken} starts a program that is gone`);
  const old = age(newest, mac.now);
  if (old) clue(...old);
  const doubt = part.find((find) => find.doubt)?.doubt;
  if (doubt) evidence.push(`but not sure: ${doubt}`);
  const kind = biggest.place === "settings" ? "support" : biggest.place;
  const paths = sorted.map(({ path }) => path);
  return {
    id: idFor(kind, owner, paths),
    kind, owner, paths, score, evidence, newest,
    name: biggest.name,
    sizes: sorted.map(({ bytes }) => bytes),
    bytes: part.reduce((sum, { bytes }) => sum + bytes, 0),
    sure: doubt ? "low" : sureness(score),
    regenerable: part.every(({ place }) => place === "cache" || place === "settings"),
    userData: part.some(({ place }) => place === "support" || place === "container" || place === "group"),
    root: part.some(({ root }) => root),
  };
}

/** One folder that is a leftover by itself, such as a game library. */
function single(mac: Surroundings, kind: Leftover["kind"], what: Awaited<ReturnType<Measure>> & { owner: string; name: string; path: string; score: number; evidence: string[] }): Leftover {
  const old = age(what.newest, mac.now);
  const doubt = what.unsure ? "not all of it could be looked at" : what.newest !== null && mac.now - what.newest < RECENT ? "it was used not long ago" : null;
  const score = what.score + (old?.[0] ?? 0);
  return {
    id: idFor(kind, what.owner, [what.path]),
    kind, score,
    owner: what.owner,
    name: what.name,
    paths: [what.path],
    sizes: [what.bytes],
    bytes: what.bytes,
    newest: what.newest,
    sure: doubt ? "low" : sureness(score),
    evidence: [...what.evidence, ...(old ? [old[1]] : []), ...(doubt ? [`but not sure: ${doubt}`] : [])],
    regenerable: kind === "dev cache",
    userData: kind !== "dev cache",
    root: what.path.startsWith(`${mac.library}/`),
  };
}

async function gameLibraries(mac: Surroundings, measure: Measure): Promise<Leftover[]> {
  const found: Leftover[] = [];
  for (const base of [join(mac.home, "Library/Application Support"), join(mac.library, "Application Support"), ...mac.shared]) {
    for (const entry of list(base)) {
      const launchers = launchersOf(entry.name);
      if (!launchers || !entry.isDirectory()) continue;
      const path = join(base, entry.name);
      // An app inside the library itself is part of what was left.
      if (mac.apps.some((app) => !app.path.startsWith(`${path}/`) && launchers.includes(plain(basename(app.path))))) continue;
      const size = await measure(path);
      if (size.bytes === 0) continue;
      const holds = contentsOf(path);
      found.push(single(mac, "game library", { owner: entry.name, name: entry.name, path, ...size, score: 4 + (holds.length > 0 ? 2 : 0), evidence: [`${entry.name}'s app isn't installed`, "no app on this Mac has that name", ...holds] }));
    }
  }
  return found;
}

/** Which games a library holds: by the names of folders, and Steam's own lists. */
function contentsOf(library: string): string[] {
  const steam = join(library, "steamapps");
  const listed = new Set<string>();
  const holds: string[] = [];
  for (const { name } of list(steam)) {
    if (!/^appmanifest_.*\.acf$/.test(name)) continue;
    try {
      const text = readSmall(join(steam, name), 64 << 10).toString("utf8");
      const value = (key: string) => new RegExp(`"${key}"\\s+"([^"]*)"`).exec(text)?.[1];
      if (value("name")) holds.push(`the game ${value("name")}`);
      if (value("installdir")) listed.add(value("installdir")!);
    } catch {
      // Too big, or gone.
    }
  }
  for (const entry of list(join(steam, "common"))) if (entry.isDirectory() && !listed.has(entry.name)) holds.push(`the folder ${entry.name}, which Steam doesn't list`);
  for (const name of ["Account", "Agent", "Games"]) if (list(library).some((entry) => entry.name === name && entry.isDirectory())) holds.push(`a folder ${name}`);
  return holds;
}

/** Packs of a game, such as The Sims 4's, without the game. */
async function gameData(mac: Surroundings, index: ReturnType<typeof indexOf>, measure: Measure): Promise<Leftover[]> {
  const found: Leftover[] = [];
  for (const base of mac.appFolders) {
    for (const entry of list(base)) {
      if (!entry.isDirectory() || entry.name.endsWith(".app") || entry.name.startsWith(".")) continue;
      const path = join(base, entry.name);
      const packs = list(path).filter((pack) => pack.isDirectory() && /^(EP|GP|SP|FP)\d+$/.test(pack.name)).length;
      const game = entry.name.replace(/ Packs?$/, "");
      if (packs === 0 || appsIn(path, 2).size > 0 || index.hasName(game)) continue;
      const size = await measure(path);
      found.push(single(mac, "game data", { owner: game, name: entry.name, path, ...size, score: 6, evidence: [`${game} isn't installed`, "no app on this Mac has that name", `${packs} folders with packs for it`] }));
    }
  }
  return found;
}

async function xcodeCaches(mac: Surroundings, measure: Measure): Promise<Leftover[]> {
  if (mac.xcode) return [];
  const found: Leftover[] = [];
  for (const name of ["Xcode/DerivedData", "CoreSimulator"]) {
    const path = join(mac.home, "Library/Developer", name);
    if (!lstatSync(path, { throwIfNoEntry: false })?.isDirectory()) continue;
    const size = await measure(path);
    if (size.bytes > 0) found.push(single(mac, "dev cache", { owner: "com.apple.dt.Xcode", name: basename(path), path, ...size, score: 6, evidence: ["Xcode isn't installed", "a build folder without its tools"] }));
  }
  return found;
}

/** The app it belonged to, if that is installed again. */
export function ownerBack(apps: InstalledApp[], { owner, name, paths }: Pick<Leftover, "owner" | "name" | "paths">): InstalledApp | null {
  const vendor = vendorOf(owner);
  const back = (app: InstalledApp) => {
    // An app inside of it is a part of what was left.
    if (paths.some((path) => app.path.startsWith(`${path}/`))) return false;
    const one = indexOf([app]);
    return one.hasId(owner) || (vendor !== null && one.vendors.has(vendor)) || one.hasName(name) || one.hasName(owner) || (launchersOf(name) ?? []).includes(plain(basename(app.path)));
  };
  return apps.find(back) ?? null;
}
