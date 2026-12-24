import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { loginLabel } from "./login.ts";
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
  expect(mac.hands.turnedOff()).toEqual([{ label: LABEL, name: LABEL, login: false, program: join(mac.home, "bin/agent") }]);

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

test("out of the owner's cage nothing needs the password", async () => {
  const path = agent();
  await mac.hands.run(await off());
  const prepared = await mac.hands.prepare(mac.hands.release(mac.hands.cage()[0]!.id));
  expect(prepared).toMatchObject({ action: "quarantine_restore", admin: false, facts: { root: false, ours: true } });
  expect(await mac.hands.run(JSON.parse(JSON.stringify(prepared)))).toMatchObject({ ok: true });
  expect(existsSync(path)).toBe(true);
});

test("a login item is taken off macOS's list, and put on it again from the cage", async () => {
  const app = mac.file("~/Applications/My Notes.app");
  mac.state.login = ["/Applications/Other.app", app];
  const label = loginLabel(app);
  expect(label).toMatch(/^login-item\.My-Notes\.[0-9a-f]{8}$/);
  const outcome = await mac.hands.run(await mac.hands.prepare({ action: "startup_disable", params: { label, scope: "login_item" } }));
  expect(outcome).toMatchObject({ ok: true, undo: { request: { action: "startup_enable", params: { label } } } });
  expect(mac.state.login).toEqual(["/Applications/Other.app"]);
  expect(mac.hands.cage()).toMatchObject([{ name: "My Notes", from: app, root: false }]);
  expect(mac.hands.turnedOff()).toEqual([{ label, name: "My Notes", login: true, program: app }]);
  expect(await mac.hands.undo(outcome.undo!)).toMatchObject({ ok: true });
  expect(mac.state.login).toEqual(["/Applications/Other.app", app]);
  expect(mac.hands.cage()).toEqual([]);
  // Without its scope it's a launch agent that is meant, and there is none.
  await expect(mac.hands.prepare({ action: "startup_disable", params: { label } })).rejects.toMatchObject({ status: 404 });
});
