import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { NOW, pretendMac, type PretendMac } from "../ops/pretend.ts";
import { DAY } from "../ops/words.ts";
import { Storage, itemId, type StorageOptions } from "./scan.ts";

let mac: PretendMac;
beforeEach(() => void (mac = pretendMac()));
afterEach(() => mac.stop());

const storage = (more: Partial<StorageOptions> = {}) =>
  new Storage({
    home: mac.home, library: mac.library, file: join(mac.data, "basement/storage.json"), walker: mac.mac.walker, now: () => mac.state.now,
    run: (command) => mac.mac.run(command),
    surroundings: async () => ({
      home: mac.home, library: mac.library, shared: [], appFolders: [], now: mac.state.now,
      apps: [{ name: "Other", bundleId: "org.other.app", path: "/Applications/Other.app", team: null, system: false }],
      tools: [], projects: [], receipts: [], brokenStartup: [], running: [], xcode: true,
    }),
    ...more,
  });
const old = (path: string, days = 400) => utimesSync(path, (NOW - days * DAY) / 1000, (NOW - days * DAY) / 1000);

test("tells what could be freed, kind by kind, and remembers it", async () => {
  mac.file("~/Library/Caches/com.thing.app/a", "x".repeat(20_000));
  mac.file("~/Library/Caches/com.apple.Something/a");
  mac.file("~/Library/Caches/Homebrew/a");
  old(mac.file("~/Downloads/setup.dmg"));
  mac.file("~/Downloads/new.dmg");
  old(mac.file("~/Downloads/thesis.pdf"));
  mac.state.now = Date.now();
  const all = storage();
  const seen: string[] = [];
  expect(await all.scan({ only: ["pkg_brew", "user_caches", "old_installers"], onFound: ({ id }) => seen.push(id) })).toEqual({ stopped: false });
  expect(seen).toEqual(["pkg_brew", "user_caches", "old_installers"]);
  const [brew, caches, installers] = all.reclaimable();
  expect(brew).toMatchObject({ id: "pkg_brew", tier: "T1", pick: false, items: 1, choices: [], reportOnly: null });
  expect(caches).toMatchObject({ items: 1, sample: ["~/Library/Caches/com.thing.app"], bytes: 20_480 });
  expect(installers).toMatchObject({ pick: true, items: 1, choices: [{ id: itemId("old_installers", join(mac.home, "Downloads/setup.dmg")), path: "~/Downloads/setup.dmg" }] });
  expect(installers!.choices[0]!.id).toMatch(/^it_[0-9a-f]{8}$/);
  expect(storage().reclaimable()).toEqual(all.reclaimable());
});

test("what an uninstalled app left isn't counted as a cache too", async () => {
  for (const path of ["~/Library/Caches/com.gone.app/a", "~/Library/Application Support/com.gone.app/a", join(mac.library, "Application Support/com.gone.app/a")]) {
    old(mac.file(path));
    old(join(path.startsWith("~") ? join(mac.home, path.slice(2)) : path, ".."));
  }
  const all = storage();
  await all.scan({ only: ["user_caches", "app_leftovers", "app_leftovers_library"] });
  expect(all.items("user_caches")).toEqual([]);
  expect(all.reclaimable()).toMatchObject([{ id: "app_leftovers", items: 2, pick: true, reportOnly: null }, { id: "app_leftovers_library", items: 1, reportOnly: expect.stringContaining("admin password") }]);
});

test("mail and messages aren't even measured", async () => {
  mac.file("~/Library/Mail/secret");
  const asked: string[] = [];
  const all = storage({ walker: { ...mac.mac.walker, measure: (path) => (asked.push(path), mac.mac.walker.measure(path)), list: (path) => mac.mac.walker.list(path) } });
  await all.scan({ only: ["mail_attachments", "system_data"] });
  expect(asked.some((path) => path.includes("Mail"))).toBe(false);
  expect(all.reclaimable()[0]).toMatchObject({ id: "mail_attachments", bytes: 0, reportOnly: expect.stringContaining("never looks") });
});

test("without knowing the installed apps nothing counts as left over", async () => {
  old(mac.file("~/Library/Caches/com.gone.app/a"));
  const all = storage({ surroundings: () => Promise.reject(new Error("Install the tools.")) });
  await all.scan({ only: ["app_leftovers"] });
  expect(all.leftovers()).toEqual([]);
  expect(all.reclaimable()).toMatchObject([{ id: "app_leftovers", items: 0, reportOnly: "Install the tools." }]);
});

test("stops when the Mac is busy, and keeps what it knew", async () => {
  mac.file("~/Library/Caches/Homebrew/a");
  let busy = false;
  const all = storage({ busy: () => busy });
  await all.scan({ only: ["pkg_brew"] });
  const before = all.reclaimable();
  busy = true;
  expect(await all.scan()).toEqual({ stopped: true });
  expect(all.reclaimable()).toEqual(before);
});

test("measures again after a day, or when asked", async () => {
  mac.file("~/Library/Caches/Homebrew/deep/a");
  const all = storage();
  const scan = async (fresh = false) => {
    await all.scan({ only: ["pkg_brew"], fresh });
    return all.items("pkg_brew")![0]!.bytes;
  };
  expect(await scan()).toBe(8192);
  mac.file("~/Library/Caches/Homebrew/deep/b");
  expect(await scan()).toBe(8192);
  expect(await scan(true)).toBe(16_384);
  mac.file("~/Library/Caches/Homebrew/deep/c");
  mac.state.now += DAY + 1;
  expect(await scan()).toBe(24_576);
});

test("a broken file from an earlier scan is only forgotten", () => {
  mkdirSync(join(mac.data, "basement"));
  writeFileSync(join(mac.data, "basement/storage.json"), "{");
  expect(storage().reclaimable()).toEqual([]);
});
