import { afterAll, beforeAll, expect, test } from "bun:test";
import { appendFileSync, mkdirSync, renameSync, symlinkSync, utimesSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { canonical, changed, look, measured, sensitive, withinFold } from "./files.ts";
import { pretendMac, type PretendMac } from "./pretend.ts";

let mac: PretendMac;
beforeAll(() => void (mac = pretendMac()));
afterAll(() => mac.stop());

test("a path is told as it is on the disk, whatever its case", () => {
  const file = mac.file("~/Notes/One.txt");
  expect(canonical(join(mac.home, "NOTES/one.TXT"))).toBe(file);
  expect(canonical(join(mac.home, "Notes/../Notes/One.txt/"))).toBe(file);
  expect(canonical("Notes/One.txt")).toBeNull();
  expect(canonical(join(mac.home, "Nowhere/One.txt"))).toBeNull();
});

test("links on the way are followed, but one at the end is the thing itself", () => {
  const real = mac.file("~/real/file");
  symlinkSync(join(mac.home, "real"), join(mac.home, "shortcut"));
  expect(canonical(join(mac.home, "shortcut/file"))).toBe(real);
  expect(canonical(join(mac.home, "shortcut"))).toBe(join(mac.home, "shortcut"));
});

test("secrets are recognized in any case", () => {
  for (const path of ["/Users/x/Library/Keychains/a", "/Users/x/library/KEYCHAINS", "/Users/x/.ssh/id", "/Users/x/app/.env.local", "/Users/x/Library/Mobile Documents/a"]) expect(sensitive(path)).toBe(true);
  expect(sensitive("/Users/x/Documents/environment")).toBe(false);
  expect(withinFold("/Users/X/.T3/a", "/Users/x/.t3")).toBe(true);
  expect(withinFold("/Users/x/.t33", "/Users/x/.t3")).toBe(false);
});

test("a file that changed, moved or was replaced isn't the same any more", async () => {
  const { walker } = mac.mac;
  const make = (name: string) => {
    const path = mac.file(`~/watched/${name}`);
    return { path, was: look(path)! };
  };
  const same = make("same");
  expect(await changed(same.was, walker)).toBeNull();
  const edited = make("edited");
  appendFileSync(edited.path, "more");
  utimesSync(edited.path, 5, 5);
  expect(await changed(edited.was, walker)).toContain("changed");
  const swapped = make("swapped");
  renameSync(swapped.path, `${swapped.path}.old`);
  expect(await changed(swapped.was, walker)).toBe("it is gone");
  writeFileSync(swapped.path, "another");
  expect(await changed(swapped.was, walker)).toContain("something else");
});

test("a folder on the way that became a link counts as changed", async () => {
  const path = mac.file("~/way/inner/file");
  const was = look(path)!;
  renameSync(join(mac.home, "way"), join(mac.home, "way2"));
  symlinkSync(join(mac.home, "way2"), join(mac.home, "way"));
  expect(await changed(was, mac.mac.walker)).toContain("somewhere else");
});

test("a folder that grew deep inside counts as changed", async () => {
  mac.file("~/big/a/b/one");
  const folder = join(mac.home, "big");
  const was = await measured(look(folder)!, mac.mac.walker, 2_000);
  expect(await changed(was, mac.mac.walker)).toBeNull();
  mkdirSync(join(folder, "a/b/c"));
  for (let n = 0; n < 5; n++) mac.file(`~/big/a/b/c/${n}`);
  expect(await changed(was, mac.mac.walker)).toContain("more was put into it");
});
