import { afterEach, beforeEach, expect, test } from "bun:test";
import { appendFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import type { Leftover } from "../storage/index.ts";
import { job, NOW, pretendMac, type PretendMac } from "./pretend.ts";

let mac: PretendMac;
beforeEach(() => void (mac = pretendMac()));
afterEach(() => mac.stop());

const LABEL = "com.gone.app.helper";
function daemon() {
  const program = mac.file(join(mac.library, "PrivilegedHelperTools", LABEL), "program");
  const plist = mac.file(join(mac.library, `LaunchDaemons/${LABEL}.plist`), job(LABEL, program));
  mac.state.services.set(`system/${LABEL}`, { path: plist, program, pid: 900 });
  return { program, plist };
}
const remove = () => mac.hands.prepare({ action: "daemon_remove", params: { label: LABEL } });
const installed = (bundleId: string, team: string | null = null) => ({ name: "App", path: "/Applications/App.app", bundleId, team, system: false });

test("a service whose app is gone goes into root's cage, and comes back", async () => {
  const { program, plist } = daemon();
  const prepared = await remove();
  expect(prepared).toMatchObject({ admin: true, facts: { orphan: true, root: true } });
  expect(prepared.commands[0]).toEqual(["/bin/launchctl", "bootout", `system/${LABEL}`]);
  const sudo = await mac.unlock();
  const outcome = await mac.hands.run(prepared, { sudo });
  expect(outcome).toMatchObject({ ok: true, undo: { admin: true } });
  // Exactly what was shown, and nothing else.
  expect(mac.state.asRoot).toEqual(prepared.commands);
  expect(existsSync(program) || existsSync(plist)).toBe(false);
  expect(mac.hands.cage()).toMatchObject([{ name: LABEL, root: true }]);

  expect(await mac.hands.undo(outcome.undo!, { sudo })).toMatchObject({ ok: true });
  expect(existsSync(program) && existsSync(plist)).toBe(true);
  expect(mac.state.asRoot.at(-1)).toEqual(["/bin/launchctl", "bootstrap", "system", plist]);
  expect(mac.hands.cage()).toEqual([]);
});

test("without the password nothing runs as root", async () => {
  daemon();
  expect(await mac.hands.run(await remove())).toMatchObject({ ok: false, why: "password" });
  expect(mac.state.asRoot).toEqual([]);
});

test("a service whose app is there, or came back, stays", async () => {
  daemon();
  const prepared = await remove();
  mac.state.installed.push(installed("com.gone.other"));
  await expect(remove()).rejects.toThrow("is installed");
  expect(await mac.hands.run(prepared, { sudo: await mac.unlock() })).toMatchObject({ ok: false, why: "stale" });
  mac.state.installed = [installed("org.other.app", "TEAM123456")];
  mac.state.signers.set(join(mac.library, "PrivilegedHelperTools", LABEL), { team: "TEAM123456" });
  await expect(remove()).rejects.toThrow("is installed");
  expect(mac.state.asRoot).toEqual([]);
});

test("a program changed after the yes isn't touched, nor are other commands than the approved ones run", async () => {
  const { program } = daemon();
  const prepared = await remove();
  const sudo = await mac.unlock();
  const other = structuredClone(prepared);
  other.commands[0] = ["/bin/launchctl", "bootout", "system/com.other.thing"];
  expect(await mac.hands.run(other, { sudo })).toMatchObject({ ok: false, why: "stale" });
  appendFileSync(program, "changed");
  expect(await mac.hands.run(prepared, { sudo })).toMatchObject({ ok: false, why: "stale" });
  expect(mac.state.asRoot).toEqual([]);
});

const leftover = (path: string): Leftover => ({
  id: "lo_x", kind: "support", owner: "com.gone.app", name: "Gone", paths: [path], sizes: [5000], bytes: 5000, sure: "high", score: 8, evidence: [], regenerable: false, userData: true, root: true, newest: null,
});

test("only known leftovers in /Library go into the cage", async () => {
  const path = mac.file(join(mac.library, "Application Support/Gone/data"));
  const folder = join(mac.library, "Application Support/Gone");
  const away = (...paths: string[]) => mac.hands.prepare({ action: "leftovers_quarantine", params: { paths } });
  await expect(away(folder)).rejects.toThrow("isn't known");
  mac.state.leftovers = [leftover(folder)];
  for (const bad of [mac.library, join(mac.library, "Application Support"), "/etc/hosts", join(mac.library, "Keychains/x"), `${folder}/../Gone`, mac.home, join(mac.library, "application support/compainy/cage")]) {
    await expect(away(bad)).rejects.toMatchObject({ status: 403 });
  }
  const outcome = await mac.hands.run(await away(folder), { sudo: await mac.unlock() });
  expect(outcome.ok).toBe(true);
  expect(existsSync(path)).toBe(false);
  await mac.hands.undo(outcome.undo!, { sudo: await mac.unlock() });
  expect(existsSync(path)).toBe(true);
});

test("a cage record that was tampered with is never believed as root", async () => {
  daemon();
  const outcome = await mac.hands.run(await remove(), { sudo: await mac.unlock() });
  const manifest = mac.mac.cage.all()[0]!;
  const before = structuredClone(manifest);
  for (const change of [{ from: "/etc/sudoers.d/evil" }, { from: join(mac.library, "LaunchDaemons") }, { at: mac.file("~/evil.plist") }, { ino: "1" }]) {
    Object.assign(manifest.items[0]!, before.items[0], change);
    mac.mac.cage.write(manifest);
    await expect(mac.hands.prepare(outcome.undo!.request)).rejects.toThrow();
  }
});

test("snapshots are named exactly", async () => {
  const name = "com.apple.TimeMachine.2026-12-20-101010.local";
  mac.state.snapshots = [name];
  for (const bad of ["/", "/Volumes/Backup", "com.apple.os.update-1", `${name} /`]) await expect(mac.hands.prepare({ action: "snapshot_delete", params: { name: bad } })).rejects.toMatchObject({ status: 400 });
  const outcome = await mac.hands.run(await mac.hands.prepare({ action: "snapshot_delete", params: { name } }), { sudo: await mac.unlock() });
  expect(outcome.ok).toBe(true);
  expect(mac.state.asRoot).toEqual([["/usr/bin/tmutil", "deletelocalsnapshots", "2026-12-20-101010"]]);
});

test("root's processes: macOS's own never, others with the password", async () => {
  const add = (pid: number, path: string) => mac.state.processes.set(pid, { pid, startedUs: NOW * 1000, uid: process.getuid!(), zombie: false, name: "helper", path });
  add(50, "/usr/libexec/something");
  add(51, "/Library/PrivilegedHelperTools/x");
  const kill = (pid: number) => mac.hands.prepare({ action: "kill_root_process", params: { pid, startedAt: NOW } });
  await expect(kill(50)).rejects.toMatchObject({ status: 403 });
  expect(await mac.hands.run(await kill(51), { sudo: await mac.unlock() })).toMatchObject({ ok: true });
  expect(mac.state.asRoot).toEqual([["/bin/kill", "-s", "TERM", "51"]]);
});

test("the fixed ones run their commands", async () => {
  const sudo = await mac.unlock();
  expect(await mac.hands.run(await mac.hands.prepare({ action: "dns_flush", params: {} }), { sudo })).toMatchObject({ ok: true });
  expect(mac.state.asRoot).toEqual([["/usr/bin/dscacheutil", "-flushcache"], ["/usr/bin/killall", "-HUP", "mDNSResponder"]]);
  mac.state.answers = () => ({ stdout: " UUID: 1\n UUID: 2\n" });
  const dump = await mac.hands.run(await mac.hands.prepare({ action: "btm_dump", params: {} }), { sudo });
  expect(dump).toMatchObject({ ok: true, said: "2 background items found." });
});
