import { afterEach, expect, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { ACTIONS } from "./index.ts";
import { job, pretendMac, typed, type PretendMac } from "./pretend.ts";

let mac: PretendMac;
afterEach(() => mac.stop());

test("a dry run says what it would do and touches nothing", async () => {
  mac = pretendMac({ dryRun: true });
  const file = mac.file("~/old.zip");
  const label = "com.example.agent";
  const agent = mac.file(`~/Library/LaunchAgents/${label}.plist`, job(label, file));
  mac.app("com.spotify.client", 100);
  const password = typed();
  const unlocked = await mac.hands.unlock(password);
  if (!unlocked.ok) throw new Error(unlocked.said);
  expect(password.every((byte) => byte === 0)).toBe(true);
  for (const request of [
    { action: "files_trash" as const, params: { paths: [file] } },
    { action: "startup_disable" as const, params: { label } },
    { action: "app_quit" as const, params: { bundleId: "com.spotify.client" } },
    { action: "dns_flush" as const, params: {} },
  ]) {
    expect(await mac.hands.run(await mac.hands.prepare(request), { sudo: unlocked.session })).toMatchObject({ ok: true, pretend: true, undo: null });
  }
  expect(existsSync(file) && existsSync(agent)).toBe(true);
  expect(mac.state.apps).toHaveLength(1);
  expect(mac.state.asRoot).toEqual([]);
  expect(mac.state.ran.every((command) => command[1] === "print")).toBe(true);
  expect(readdirSync(mac.data)).toEqual([]);
});

test("exactly these need the admin password", () => {
  mac = pretendMac();
  expect(Object.entries(ACTIONS).filter(([, { admin }]) => admin).map(([action]) => action).sort()).toEqual(
    ["btm_dump", "daemon_remove", "dns_flush", "kill_root_process", "leftovers_quarantine", "quarantine_restore", "snapshot_delete"],
  );
});

test("what can't be checked isn't done", async () => {
  mac = pretendMac();
  const file = mac.file("~/old.zip");
  const prepared = await mac.hands.prepare({ action: "files_trash", params: { paths: [file] } });
  mac.mac.helper.trash = async () => {
    throw new Error("The helper stopped.");
  };
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, partial: false, why: "failed" });
  expect(existsSync(join(mac.home, "old.zip"))).toBe(true);
});
