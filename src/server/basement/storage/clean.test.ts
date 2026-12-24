import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readdirSync, renameSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { pretendMac, type PretendMac } from "../ops/pretend.ts";
import { categoryOf } from "./categories.ts";
import type { Leftover } from "./leftovers.ts";
import { itemId } from "./scan.ts";

let mac: PretendMac;
beforeEach(() => void (mac = pretendMac()));
afterEach(() => mac.stop());

/** As if a scan had found these. */
function scanned(category: string, ...paths: string[]): string[] {
  const { tier, gated = false } = categoryOf(category)!;
  mac.state.scanned.set(category, paths.map((path) => ({ id: itemId(category, path), path, bytes: 8192, newest: 1, tier: tier ?? "T2", gated, denied: null })));
  return paths.map((path) => itemId(category, path));
}
const cache = (name: string) => {
  mac.file(`~/Library/Caches/${name}/deep/file`);
  return join(mac.home, "Library/Caches", name);
};
const clean = (categoryIds: string[], itemIds?: string[]) => mac.hands.prepare({ action: "storage_clean", params: { categoryIds, ...(itemIds ? { itemIds } : {}) } });

test("empties caches, leaves their folders, and measures what it freed", async () => {
  const path = cache("com.thing.app");
  scanned("user_caches", path);
  const prepared = await clean(["user_caches"]);
  expect(prepared).toMatchObject({ frees: 8192, facts: { tier: "T1", gated: false }, targets: [{ kind: "category", id: "user_caches" }, { kind: "path", path }] });
  const { empty } = mac.mac.walker;
  mac.mac.walker.empty = async (...args) => {
    const result = await empty.apply(mac.mac.walker, args);
    mac.state.free += 7000;
    return result;
  };
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: true, changed: { freed: 7000, paths: [path] }, undo: null });
  expect(readdirSync(path)).toEqual([]);
});

test("when the disk shows nothing yet, it says that the size is an estimate", async () => {
  scanned("user_caches", cache("com.thing.app"));
  expect(await mac.hands.run(await clean(["user_caches"]))).toMatchObject({ ok: true, changed: { freed: 8192, estimated: true } });
});

test("uses a tool's own command where there is one, once", async () => {
  scanned("pkg_go_build", cache("go-build"), join(mac.home, "go/pkg/mod"));
  mac.file("~/go/pkg/mod/x");
  mac.state.tools.set("go", "/opt/homebrew/bin/go");
  scanned("pkg_brew", cache("Homebrew"));
  mac.state.tools.set("brew", "/opt/homebrew/bin/brew");
  const outcome = await mac.hands.run(await clean(["pkg_go_build", "pkg_brew"]));
  expect(outcome.ok).toBe(true);
  expect(mac.state.ran).toEqual([["/opt/homebrew/bin/go", "clean", "-cache"], ["/opt/homebrew/bin/go", "clean", "-modcache"], ["/opt/homebrew/bin/brew", "cleanup", "--prune=all"]]);
  expect(existsSync(join(mac.home, "Library/Caches/Homebrew/deep/file"))).toBe(true);
});

test("an old version that still runs keeps Homebrew's cleanup away", async () => {
  const prefix = join(mac.home, "homebrew");
  for (const version of ["1.0", "2.0"]) mac.file(join(prefix, `Cellar/node/${version}/bin/node`));
  mac.file(join(prefix, "opt/x"));
  symlinkSync("../Cellar/node/2.0", join(prefix, "opt/node"));
  scanned("pkg_brew", cache("Homebrew"));
  const prepared = await clean(["pkg_brew"]);
  mac.state.running = [join(prefix, "Cellar/node/1.0/bin/node")];
  await expect(clean(["pkg_brew"])).rejects.toThrow("node 1.0");
  expect(await mac.hands.run(prepared)).toMatchObject({ why: "stale" });
  mac.state.running = [join(prefix, "Cellar/node/2.0/bin/node")];
  expect((await clean(["pkg_brew"])).text).toContain("Homebrew");
});

test("chosen things go to the Trash and can be put back", async () => {
  const [keep, go] = [mac.file("~/Downloads/keep.dmg"), mac.file("~/Downloads/go.dmg")];
  const [, id] = scanned("old_installers", keep, go);
  await expect(clean(["old_installers"])).rejects.toThrow("has to be chosen");
  const outcome = await mac.hands.run(await clean(["old_installers"], [id!]));
  expect(outcome).toMatchObject({ ok: true, changed: { trashed: 8192, paths: [go] } });
  expect(outcome.changed.freed).toBeUndefined();
  expect([existsSync(keep), existsSync(go)]).toEqual([true, false]);
  await mac.hands.undo(outcome.undo!);
  expect(existsSync(go)).toBe(true);
});

test("nothing outside the list of folders is cleaned, whatever a scan says", async () => {
  const outside = [mac.file("~/Documents/thesis"), mac.file("~/.t3/projects/x/file"), mac.file("~/Library/Keychains/x"), mac.file(join(mac.library, "Caches/x"))];
  for (const path of outside) await expect(clean(["user_caches"], scanned("user_caches", path))).rejects.toMatchObject({ status: 403 });
  for (const path of [mac.file("~/.T3/projects/x/movie"), mac.file("~/app/node_modules/x"), mac.file("~/app/Target/x"), mac.file("~/.compainy/compainy.db"), mac.file("~/.ssh/id")]) {
    await expect(clean(["large_old_files"], scanned("large_old_files", path))).rejects.toMatchObject({ status: 403 });
  }
});

test("a link in the caches leads nowhere", async () => {
  const precious = mac.file("~/Documents/thesis/chapter");
  mac.file("~/Library/Caches/x/y");
  symlinkSync(join(mac.home, "Documents"), join(mac.home, "Library/Caches/link"));
  const at = (path: string) => scanned("user_caches", join(mac.home, "Library/Caches", path));
  await expect(clean(["user_caches"], at("link"))).rejects.toThrow("only a link");
  await expect(clean(["user_caches"], at("link/thesis"))).rejects.toMatchObject({ status: 403 });
  expect(existsSync(precious)).toBe(true);
});

test("a cache swapped for a link after the yes isn't followed", async () => {
  const path = cache("com.thing.app");
  const precious = mac.file("~/Documents/thesis");
  scanned("user_caches", path);
  const prepared = await clean(["user_caches"]);
  renameSync(path, `${path}.old`);
  symlinkSync(join(mac.home, "Documents"), path);
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, why: "stale" });
  expect(existsSync(precious)).toBe(true);
});

test("one that grew a lot since it was shown is asked about again", async () => {
  const path = cache("com.thing.app");
  scanned("user_caches", path);
  const prepared = await clean(["user_caches"]);
  mac.file(join(path, "deep/more"), "x".repeat(50_000));
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, why: "stale" });
});

test("build caches stay while something protected builds", async () => {
  const [id] = scanned("pkg_cargo", mac.file("~/.cargo/registry/cache/x").replace(/\/x$/, ""));
  scanned("user_caches", cache("com.thing.app"));
  const prepared = await clean(["pkg_cargo"]);
  mac.state.building = true;
  expect(await mac.hands.run(prepared)).toMatchObject({ why: "stale" });
  await expect(clean(["pkg_cargo"], [id!])).rejects.toThrow("building");
  // Together with others it's only left out.
  const both = await clean(["pkg_cargo", "user_caches"]);
  expect(both.targets.filter(({ kind }) => kind === "path")).toHaveLength(1);
  expect(both.detail).toContain("Left out");
});

test("protected things are left out, or refused when they are named", async () => {
  const [mine, other] = [cache("mine"), cache("other")];
  const [id] = scanned("user_caches", mine, other);
  mac.state.guarded.set(mine, "a compAIny floor uses it");
  expect((await clean(["user_caches"])).targets).toEqual([{ kind: "category", id: "user_caches" }, { kind: "path", path: other }]);
  await expect(clean(["user_caches"], [id!])).rejects.toThrow("protected");
});

test("a leftover stays when its app is back", async () => {
  const path = cache("com.gone.app");
  const [id] = scanned("app_leftovers", path);
  await expect(clean(["app_leftovers"], [id!])).rejects.toThrow("isn't known");
  const leftover: Leftover = { id: "lo_x", kind: "cache", owner: "com.gone.app", name: "Gone", paths: [path], sizes: [8192], bytes: 8192, sure: "high", score: 9, evidence: [], regenerable: true, userData: false, root: false, newest: 1 };
  mac.state.leftovers = [leftover];
  const prepared = await clean(["app_leftovers"], [id!]);
  mac.state.installed = [{ name: "Gone", path: "/Applications/Gone.app", bundleId: "com.gone.app", team: null, system: false }];
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, why: "stale" });
  mac.state.installed = [];
  expect((await mac.hands.run(prepared)).ok).toBe(true);
});

test("kinds that are only shown, unknown ones and unknown items are refused", async () => {
  for (const id of ["trash", "system_data", "apfs_snapshots", "app_leftovers_library"]) await expect(clean([id])).rejects.toMatchObject({ status: 403 });
  await expect(clean(["constructor"])).rejects.toMatchObject({ status: 404 });
  scanned("user_caches", cache("a"));
  await expect(clean(["user_caches"], ["it_00000000"])).rejects.toMatchObject({ status: 404 });
});
