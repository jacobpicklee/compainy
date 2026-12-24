import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, mkdirSync, readFileSync, renameSync, symlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { PutBack } from "../policy/index.ts";
import { pretendMac, type PretendMac } from "./pretend.ts";

let mac: PretendMac;
beforeEach(() => void (mac = pretendMac()));
afterEach(() => mac.stop());
const trash = (...paths: string[]) => mac.hands.prepare({ action: "files_trash", params: { paths } });

test("moves files and folders to the Trash, and puts them back", async () => {
  const file = mac.file("~/Downloads/old.zip", "old");
  mac.file("~/Projects/demo/a/b");
  const prepared = await trash("~/Downloads/old.zip", join(mac.home, "Projects/demo"));
  expect(prepared.targets).toEqual([{ kind: "path", path: file }, { kind: "path", path: join(mac.home, "Projects/demo") }]);
  // The journal keeps it as JSON.
  const outcome = await mac.hands.run(JSON.parse(JSON.stringify(prepared)));
  expect(outcome).toMatchObject({ ok: true, changed: { paths: [file, join(mac.home, "Projects/demo")] } });
  expect(existsSync(file)).toBe(false);
  expect(await mac.hands.settled(prepared)).toBe("done");
  const back = await mac.hands.undo(outcome.undo!);
  expect(back.ok).toBe(true);
  expect(readFileSync(file, "utf8")).toBe("old");
  expect(existsSync(join(mac.home, "Projects/demo/a/b"))).toBe(true);
});

test("refuses what is outside the home folder, secret, its own, or too much, in any case", async () => {
  mac.file("~/.ssh/id_rsa");
  mac.file("~/Library/Keychains/login.keychain-db");
  mac.file(join(mac.library, "Caches/x"));
  for (const path of ["~/.ssh/id_rsa", "~/.SSH", "~/library/KEYCHAINS/login.keychain-db", "~/.compainy", "~/.COMPAINY/key", join(mac.library, "Caches/x"), "/etc/hosts"]) {
    await expect(trash(path)).rejects.toMatchObject({ status: 403 });
  }
  mkdirSync(join(mac.home, "Documents"));
  for (const path of ["~", "~/Documents", "~/documents", "~/Library", "~/.Trash", "~/nothing", "~/../Library/Caches/x"]) await expect(trash(path)).rejects.toThrow();
});

test("a link that leads out of the home folder is no way out", async () => {
  mac.file(join(mac.library, "Caches/theirs/x"));
  symlinkSync(join(mac.library, "Caches"), join(mac.home, "way-out"));
  await expect(trash("~/way-out/theirs")).rejects.toMatchObject({ status: 403 });
  // The link itself may go, and only the link.
  const outcome = await mac.hands.run(await trash("~/way-out"));
  expect(outcome.ok).toBe(true);
  expect(existsSync(join(mac.library, "Caches/theirs/x"))).toBe(true);
});

test("what changed since it was proposed stays where it is", async () => {
  const path = mac.file("~/draft.txt");
  const prepared = await trash(path);
  renameSync(path, `${path}.mine`);
  writeFileSync(path, "written after the yes");
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, why: "stale", undo: null });
  expect(readFileSync(path, "utf8")).toBe("written after the yes");
});

test("a folder swapped for a link is noticed before it runs", async () => {
  mac.file("~/one/file");
  mac.file("~/two/file");
  const prepared = await trash("~/one/file");
  renameSync(join(mac.home, "one"), join(mac.home, "one-real"));
  symlinkSync(join(mac.home, "two"), join(mac.home, "one"));
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, why: "stale" });
  expect(existsSync(join(mac.home, "two/file"))).toBe(true);
});

test("a stop between two files leaves the rest, and what went can be put back", async () => {
  const [one, two] = [mac.file("~/one"), mac.file("~/two")];
  let step = 0;
  const outcome = await mac.hands.run(await trash(one, two), {
    beforeStep() {
      if (step++ === 1) throw new Error("The basement is paused.");
    },
  });
  expect(outcome).toMatchObject({ ok: false, partial: true, why: "stopped", changed: { paths: [one] } });
  expect(existsSync(two)).toBe(true);
  await mac.hands.undo(outcome.undo!);
  expect(existsSync(one)).toBe(true);
});

test("putting back never overwrites, and only takes what the basement moved there", async () => {
  const path = mac.file("~/file", "first");
  const outcome = await mac.hands.run(await trash(path));
  mac.file("~/file", "second");
  await expect(mac.hands.undo(outcome.undo!)).rejects.toThrow("something else");
  expect(readFileSync(path, "utf8")).toBe("second");
  const [item] = outcome.undo!.request.params.items as PutBack[];
  const put = (change: object) => mac.hands.prepare({ action: "files_put_back", params: { items: [{ ...item, ...change }] } });
  await expect(put({ original: join(mac.library, "LaunchDaemons/evil.plist") })).rejects.toMatchObject({ status: 403 });
  await expect(put({ original: join(mac.home, ".ssh2/x"), ino: 1 })).rejects.toThrow();
  await expect(put({ original: join(mac.home, "new"), trashPath: mac.file("~/elsewhere") })).rejects.toMatchObject({ status: 404 });
});
