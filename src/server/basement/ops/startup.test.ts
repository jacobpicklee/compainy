import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { job, pretendMac, type PretendMac } from "./pretend.ts";

let mac: PretendMac;
beforeEach(() => void (mac = pretendMac()));
afterEach(() => mac.stop());

const LABEL = "com.example.agent";
const domain = `gui/${process.getuid!()}`;
function agent() {
  const program = mac.file("~/bin/agent");
  const path = mac.file(`~/Library/LaunchAgents/${LABEL}.plist`, job(LABEL, program));
  mac.state.services.set(`${domain}/${LABEL}`, { path, program });
  return path;
}
const off = () => mac.hands.prepare({ action: "startup_disable", params: { label: LABEL } });

test("turning off stops it and cages its file, and turning on brings both back", async () => {
  const path = agent();
  const content = readFileSync(path, "utf8");
  const outcome = await mac.hands.run(await off());
  expect(outcome.ok).toBe(true);
  expect(existsSync(path)).toBe(false);
  expect(mac.state.services.size).toBe(0);
  const [stowed] = mac.hands.cage();
  expect(stowed).toMatchObject({ name: LABEL, from: path, root: false, id: outcome.changed.cageId });
  expect(mac.hands.release(stowed!.id)).toEqual(outcome.undo!.request);

  expect((await mac.hands.undo(outcome.undo!)).ok).toBe(true);
  expect(readFileSync(path, "utf8")).toBe(content);
  expect(mac.state.services.has(`${domain}/${LABEL}`)).toBe(true);
  expect(mac.hands.cage()).toEqual([]);
  // From now on it's one of the basement's own, so turning it off again is safe.
  expect((await off()).facts.ours).toBe(true);
});

test("a file that was changed or replaced in the cage isn't started", async () => {
  agent();
  const outcome = await mac.hands.run(await off());
  const { at } = mac.mac.cage.all()[0]!.items[0]!;
  const ready = await mac.hands.prepare(outcome.undo!.request);
  writeFileSync(at, job(LABEL, "/tmp/evil"));
  expect(await mac.hands.run(ready)).toMatchObject({ ok: false, why: "stale" });
  renameSync(at, `${at}.old`);
  writeFileSync(at, job(LABEL, "/tmp/evil"));
  await expect(mac.hands.prepare(outcome.undo!.request)).rejects.toThrow("isn't the file");
});

test("a record that was tampered with can't put a file anywhere else", async () => {
  agent();
  const outcome = await mac.hands.run(await off());
  const manifest = mac.mac.cage.all()[0]!;
  manifest.items[0]!.from = join(mac.home, ".zshrc");
  mac.mac.cage.write(manifest);
  await expect(mac.hands.prepare(outcome.undo!.request)).rejects.toMatchObject({ status: 403 });
});

test("when launchd doesn't stop it, its file stays", async () => {
  const path = agent();
  mac.state.answers = (command) => (command[1] === "bootout" ? { exitCode: 5 } : undefined);
  expect(await mac.hands.run(await off())).toMatchObject({ ok: false, partial: false });
  expect(existsSync(path)).toBe(true);
  expect(mac.hands.cage()).toEqual([]);
});

test("macOS's own and what isn't the owner's is refused", async () => {
  for (const label of ["com.apple.Dock", "COM.APPLE.dock"]) await expect(mac.hands.prepare({ action: "startup_disable", params: { label } })).rejects.toMatchObject({ status: 403 });
  mac.file(join(mac.library, "LaunchDaemons/com.example.daemon.plist"), job("com.example.daemon", "/x"));
  await expect(mac.hands.prepare({ action: "startup_disable", params: { label: "com.example.daemon" } })).rejects.toThrow("whole Mac");
  await expect(mac.hands.prepare({ action: "startup_disable", params: { label: "../evil" } })).rejects.toMatchObject({ status: 400 });
});
