import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync, existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { FolderWalker } from "./walker.ts";

let folder: string;
const walker = new FolderWalker(false);
beforeAll(() => void (folder = realpathSync(mkdtempSync(join(tmpdir(), "walk-")))));
afterAll(() => {
  walker.stop();
  rmSync(folder, { recursive: true, force: true });
});
const file = (path: string, size = 4096) => {
  mkdirSync(join(folder, path, ".."), { recursive: true });
  writeFileSync(join(folder, path), "x".repeat(size));
};
const id = (path: string) => {
  const stat = lstatSync(join(folder, path), { bigint: true });
  return [join(folder, path), String(stat.dev), String(stat.ino)] as const;
};

test("counts a file with two names once, follows no links, and stays out of keys", async () => {
  file("m/a/one");
  linkSync(join(folder, "m/a/one"), join(folder, "m/a/again"));
  file("outside/big", 1_000_000);
  symlinkSync(join(folder, "outside"), join(folder, "m/link"));
  file("m/.ssh/id");
  file("m/skipped/x");
  expect(await walker.measure(join(folder, "m"), { skip: [join(folder, "m/skipped")] })).toMatchObject({ bytes: 4096, files: 1, folders: 1, partial: false, denied: 0 });
});

test("empties a folder and never what a link in it points to", async () => {
  file("cache/a/b/c");
  file("cache/readonly/x");
  chmodSync(join(folder, "cache/readonly"), 0o500);
  file("precious/x");
  symlinkSync(join(folder, "precious"), join(folder, "cache/a/link"));
  expect(await walker.empty(...id("cache"))).toMatchObject({ error: null });
  expect(readdirSync(join(folder, "cache"))).toEqual([]);
  expect(existsSync(join(folder, "precious/x"))).toBe(true);
});

test("leaves a folder alone that isn't the one it was told", async () => {
  file("other/x");
  file("wanted/x");
  const [, dev, ino] = id("other");
  expect((await walker.empty(join(folder, "wanted"), dev, ino)).error).toContain("swapped");
  expect(existsSync(join(folder, "wanted/x"))).toBe(true);
});

test("what isn't there is told as unread", async () => {
  expect(await walker.list(join(folder, "nothing"))).toBeNull();
  expect(await walker.measure(join(folder, "nothing"))).toMatchObject({ bytes: 0, partial: true });
});
