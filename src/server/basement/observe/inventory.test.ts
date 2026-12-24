import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import { mkdirSync, rmSync, utimesSync } from "node:fs";
import { join } from "node:path";
import { tempFolder } from "../../engine/testing.ts";
import { Store } from "../../store.ts";
import { BasementStore, type Item } from "../store.ts";
import { Inventory, type Part, type Source } from "./inventory.ts";
import { Unavailable } from "./run.ts";

let home: string, store: Store, kept: BasementStore;
let changed: Part[], busy: boolean, looks: number, inventory: Inventory;
let look: () => Item[] | Promise<Item[]>;
const thing = (key: string, version: number, seen = 0) => ({ key, version, seen });
const source: Source<ReturnType<typeof thing>> = {
  id: "things",
  part: "drawers",
  every: 60_000,
  timeout: 200,
  passing: ["seen"],
  look: async () => (looks++, (await look()) as never),
  tell: (kind, { key, version }) => (key === "quiet" ? null : `${kind} ${key} ${version}`),
};
const open = (more: Partial<Source> = {}) => new Inventory({ store: kept, sources: [{ ...source, ...more } as unknown as Source], busy: () => busy, changed: (part) => changed.push(part) });
beforeEach(() => {
  home = tempFolder();
  store = new Store(home);
  kept = new BasementStore(store);
  [changed, busy, looks] = [[], false, 0];
  look = () => [thing("a", 1)];
  inventory = open();
});
afterEach(async () => {
  await inventory.stop();
  store.close();
  rmSync(home, { recursive: true });
});

test("a new version is kept only when something changed, and what changed is told", async () => {
  await inventory.round();
  expect(inventory.found("things")!.items).toEqual([thing("a", 1)]);
  // The first look isn't news.
  expect(kept.changes(10)).toEqual([]);
  look = () => [thing("a", 1, 99)];
  await inventory.rescan(["drawers"]);
  expect(changed).toEqual(["drawers"]);
  expect(inventory.found("things")!.items).toEqual([thing("a", 1, 99)]);
  look = () => [thing("quiet", 1), thing("b", 1), thing("a", 2)];
  await inventory.rescan(["drawers"]);
  look = () => [thing("a", 2)];
  await inventory.rescan(["drawers"]);
  expect(changed).toHaveLength(3);
  expect(kept.changes(10).map(({ text }) => text)).toEqual(["removed b 1", "added b 1", "changed a 2"]);
});

test("it looks again when it's time, but not while the Mac is busy, unless asked", async () => {
  await inventory.round();
  await inventory.round();
  expect(looks).toBe(1);
  inventory = open({ every: 0 });
  busy = true;
  await inventory.round();
  expect(looks).toBe(1);
  await inventory.rescan(["ports"]);
  expect(looks).toBe(1);
  await inventory.rescan(["drawers"]);
  expect(looks).toBe(2);
  busy = false;
  await inventory.round();
  expect(looks).toBe(3);
});

test("what can't be read says why, and keeps what was known", async () => {
  await inventory.round();
  look = () => {
    throw new Unavailable("It may not.");
  };
  await inventory.rescan(["drawers"]);
  expect(inventory.found("things")).toMatchObject({ unavailable: "It may not.", items: [thing("a", 1)] });
  const log = spyOn(console, "error").mockImplementation(() => {});
  look = () => {
    throw new Error("a bug");
  };
  await inventory.rescan(["drawers"]);
  expect(inventory.found("things")!.unavailable).toBe("Something went wrong while looking.");
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
  look = async () => (await Bun.sleep(250), [thing("a", 5)]);
  await inventory.rescan(["drawers"]);
  expect(inventory.found("things")).toMatchObject({ unavailable: "It took too long.", items: [thing("a", 1)] });
  expect(kept.changes(10)).toEqual([]);
});

test("a watched folder that changed is looked at soon", async () => {
  const folder = join(home, "watched");
  mkdirSync(folder);
  inventory = open({ watch: [folder] });
  await inventory.round();
  utimesSync(folder, 1, 1);
  await inventory.round();
  // Installers write several files, so not at once.
  expect(looks).toBe(1);
  const later = Date.now() + 3000;
  const clock = spyOn(Date, "now").mockReturnValue(later);
  await inventory.round();
  clock.mockRestore();
  expect(looks).toBe(2);
});
