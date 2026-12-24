// The fixtures are mac-commander's: what was really found on the owner's Mac, and what was wrongly
// taken for a leftover at first.
import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { DAY } from "../ops/words.ts";
import type { InstalledApp } from "./apps.ts";
import { continues, findLeftovers, ownerBack, sureness, type Leftover, type Surroundings } from "./leftovers.ts";
import { FolderWalker } from "./walker.ts";
import { measure } from "./walk.ts";

const NOW = Date.UTC(2026, 11, 21, 12);
const app = (bundleId: string, name: string, path: string, team: string | null = null): InstalledApp => ({ bundleId, name, path, team, system: bundleId.startsWith("com.apple.") });
let home: string;
let found: Leftover[];
let mac: Surroundings;
const walker = new FolderWalker(false);

function age(path: string, at: number) {
  for (const entry of readdirSync(path, { withFileTypes: true, recursive: true })) utimesSync(join(entry.parentPath, entry.name), at / 1000, at / 1000);
  utimesSync(path, at / 1000, at / 1000);
}

beforeAll(async () => {
  home = realpathSync(mkdtempSync(join(tmpdir(), "leftovers-")));
  const [support, caches, groups] = ["Library/Application Support", "Library/Caches", "Library/Group Containers"].map((folder) => join(home, folder)) as [string, string, string];
  const make = (folder: string, ...files: string[]) => {
    for (const file of files) {
      mkdirSync(dirname(join(folder, file)), { recursive: true });
      writeFileSync(join(folder, file), "x".repeat(5000));
    }
  };
  make(caches, "com.spotify.client/Data/a.bin", "JetBrains/IdeaIC2024.1/idx.bin", "Firefox/cache2/a.bin");
  make(caches, "gopls/x", "go-build/x", "ms-playwright/x", "pypoetry/x", "lima/x", "BytecodeAlliance.wasmtime/x", "cargo-xwin/x");
  make(support, "Spotify/prefs/p.bin", "JetBrains/IdeaIC2024.1/o.bin", "Firefox/Profiles/x.default/places.sqlite", "Battle.net/Account/a.bin", "Battle.net/Cache/c.bin");
  make(support, "Steam/steamapps/common/RuneScape/bin/rs.bin", "Steam/steamapps/common/Counter-Strike Global Offensive/x.bin", "Steam/steamapps/appmanifest_1.acf");
  writeFileSync(join(support, "Steam/steamapps/appmanifest_1.acf"), `"AppState" { "name" "RuneScape" "installdir" "RuneScape" }`);
  make(support, "Corporate Clash/CorporateClash.app/Contents/MacOS/x", "go/x", "trunk/x", "bun/x", "BlenderMCP/x", "virtualenv/x", "turso/x");
  make(support, "MobileSync/x", "AddressBook/x", "Dock/x", "com.apple.akd/x", "Roblox/x", "Google/Chrome for Testing/x");
  make(groups, "6N38VWS5BX.ru.keepcoder.Telegram/x", "H7V7XYVQ7D.iTerm/x", "HUAQ24HBR6.dev.orbstack/x");
  make(join(home, "Library"), "Preferences/com.spotify.client.plist", "Preferences/com.jetbrains.intellij.ce.plist", "Developer/Xcode/DerivedData/App/o.bin");
  make(home, "Applications/The Sims 4 Packs/EP01/a.package", "Applications/The Sims 4 Packs/EP02/a.package");
  make(home, "SysLibrary/Application Support/GoneForAll/x");
  age(home, NOW - 730 * DAY);
  for (const name of ["Google", "BlenderMCP"]) age(join(support, name), NOW - 3 * DAY);
  mac = {
    home, now: NOW, library: join(home, "SysLibrary"), shared: [], appFolders: [join(home, "Applications")],
    apps: [
      app("org.blenderfoundation.blender", "Blender", "/Applications/Blender.app", "68UA947AUU"),
      app("dev.kdrag0n.MacVirt", "OrbStack", "/Applications/OrbStack.app", "HUAQ24HBR6"),
      app("com.Roblox.RobloxStudio", "Roblox Studio", "/Applications/RobloxStudio.app", "2CFABCH843"),
      app("net.corporateclash.mac", "Corporate Clash", join(support, "Corporate Clash/CorporateClash.app"), "GM3GD72GYP"),
      app("com.apple.Safari", "Safari", "/Applications/Safari.app"),
    ],
    tools: ["go", "trunk", "bun", "cargo-xwin"], projects: [], receipts: [], brokenStartup: [], running: [], xcode: false,
  };
  found = await find(mac);
});
afterAll(() => {
  walker.stop();
  rmSync(home, { recursive: true, force: true });
});

const find = (what: Surroundings) =>
  findLeftovers(what, async (path) => {
    const { bytes, newest, partial } = measure(path, [], Date.now() + 5_000);
    return { bytes, newest, unsure: partial };
  }, (path) => walker.list(path));
const of = (owner: string, more: Partial<Leftover> = {}) => found.find((one) => (one.owner === owner || one.name === owner) && Object.entries(more).every(([key, value]) => one[key as keyof Leftover] === value));

test("finds what uninstalled apps left, together", () => {
  expect(of("com.spotify.client")).toMatchObject({ sure: "high", userData: true });
  expect(of("com.spotify.client")!.paths).toHaveLength(3);
  expect(of("com.jetbrains.intellij.ce")).toMatchObject({ sure: "high" });
  expect(of("com.jetbrains.intellij.ce")!.paths).toHaveLength(3);
  expect(of("com.apple.dt.Xcode")).toMatchObject({ kind: "dev cache", sure: "high", regenerable: true });
  expect(of("ru.keepcoder.Telegram")!.sure).not.toBe("low");
  expect(of("iTerm")!.sure).not.toBe("low");
  expect(of("GoneForAll")).toMatchObject({ root: true });
});

test("is less sure of what may be somebody's profile than of a cache", () => {
  expect(of("Firefox", { regenerable: true })!.sure).toBe("high");
  expect(of("Firefox", { userData: true })!.sure).toBe("medium");
});

test("finds the libraries of games whose launcher is gone", () => {
  expect(of("Steam")).toMatchObject({ kind: "game library", sure: "high" });
  expect(of("Steam")!.evidence).toContain("the game RuneScape");
  expect(of("Steam")!.evidence).toContain("the folder Counter-Strike Global Offensive, which Steam doesn't list");
  expect(of("Battle.net")).toMatchObject({ sure: "high", userData: true });
  expect(of("The Sims 4")).toMatchObject({ kind: "game data", sure: "high" });
});

test("leaves out what belongs to an app, a tool or macOS", () => {
  const paths = found.flatMap((one) => one.paths);
  for (const name of ["Corporate Clash", "go", "trunk", "bun", "Roblox", "BlenderMCP", "MobileSync", "AddressBook", "Dock", "com.apple.akd", "gopls", "go-build", "cargo-xwin", "ms-playwright", "pypoetry", "lima", "BytecodeAlliance.wasmtime", "HUAQ24HBR6.dev.orbstack"]) {
    expect(paths.filter((path) => path.endsWith(`/${name}`))).toEqual([]);
  }
});

test("only guesses at what was used lately, or looks like a tool's", () => {
  for (const name of ["Google", "virtualenv", "turso"]) expect(of(name)!.sure).toBe("low");
});

test("only guesses where it couldn't look at everything", async () => {
  const all = await findLeftovers(mac, async () => ({ bytes: 100, newest: null, unsure: true }), (path) => walker.list(path));
  expect(all.length).toBeGreaterThan(5);
  expect(all.every(({ sure }) => sure === "low")).toBe(true);
});

test("a program that runs from there keeps it", async () => {
  const now = await find({ ...mac, running: [join(home, "Library/Application Support/Spotify/prefs/tool")] });
  expect(now.flatMap(({ paths }) => paths).some((path) => path.endsWith("Application Support/Spotify"))).toBe(false);
});

test("notices when the app is installed again", () => {
  const back = (one: string, ...apps: InstalledApp[]) => ownerBack(apps, of(one)!)?.name ?? null;
  expect(back("com.spotify.client", app("com.spotify.client", "Spotify", "/Applications/Spotify.app"))).toBe("Spotify");
  expect(back("Steam", app("com.valvesoftware.steam", "Steam", "/Applications/Steam.app"))).toBe("Steam");
  expect(back("com.spotify.client", ...mac.apps)).toBeNull();
});

test("points and names", () => {
  expect([0, 2, 3, 5, 6, 12].map(sureness)).toEqual(["low", "low", "medium", "medium", "high", "high"]);
  for (const [short, long, wanted] of [["Blender", "BlenderMCP", true], ["Roblox", "RobloxStudio", true], ["Google", "Google Chrome", true], ["Steam", "Steamer", false], ["Go", "GoLand", false], ["Arc", "Archive", false]] as const) {
    expect(continues(short, long)).toBe(wanted);
  }
});
