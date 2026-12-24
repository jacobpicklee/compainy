import { afterEach, beforeEach, expect, test } from "bun:test";
import { pretendMac, NOW, type PretendMac } from "./pretend.ts";

let mac: PretendMac;
beforeEach(() => void (mac = pretendMac()));
afterEach(() => mac.stop());
const SPOTIFY = "com.spotify.client";

test("quits an app, and can open it again", async () => {
  mac.app(SPOTIFY, 100);
  mac.state.installed.push({ name: "Spotify", path: "/Applications/Spotify.app", bundleId: SPOTIFY, team: null, system: false });
  const prepared = await mac.hands.prepare({ action: "app_quit", params: { bundleId: SPOTIFY } });
  expect(prepared).toMatchObject({ params: { bundleId: SPOTIFY, timeoutS: 10 }, admin: false, frees: 1e9, targets: [{ kind: "app", pid: 100, bundleId: SPOTIFY }] });
  const outcome = await mac.hands.run(prepared);
  expect(outcome).toMatchObject({ ok: true, changed: { pids: [100] }, undo: { request: { action: "app_launch" } } });
  expect((await mac.hands.undo(outcome.undo!)).ok).toBe(true);
  expect(mac.state.launched).toEqual([SPOTIFY]);
});

test("an app that asks about unsaved work stays open, and nothing is forced", async () => {
  mac.app(SPOTIFY, 100);
  mac.state.stubborn.add(SPOTIFY);
  const outcome = await mac.hands.run(await mac.hands.prepare({ action: "app_quit", params: { bundleId: SPOTIFY } }));
  expect(outcome).toMatchObject({ ok: false, undo: null });
  expect(outcome.said).toContain("nothing was forced");
  expect(mac.state.apps).toHaveLength(1);
});

test("a number that belongs to another process by now is left alone", async () => {
  mac.app("x.y.z", 100);
  const startedAt = NOW;
  const request = { action: "process_signal" as const, params: { pid: 100, startedAt, sig: "TERM" } };
  const prepared = await mac.hands.prepare(request);
  mac.state.processes.set(100, { ...mac.state.processes.get(100)!, startedUs: NOW * 1000 + 9e6 });
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: false, why: "stale" });
  await expect(mac.hands.prepare(request)).rejects.toThrow("another one");
  expect(mac.state.signals).toEqual([]);
});

test("a signal goes to exactly the process it was meant for", async () => {
  mac.app("x.y.z", 100);
  const prepared = await mac.hands.prepare({ action: "process_signal", params: { pid: 100, startedAt: NOW, sig: "KILL" } });
  expect(await mac.hands.run(prepared)).toMatchObject({ ok: true, undo: null });
  expect(mac.state.signals).toEqual([[100, "KILL"]]);
});

test("nonsense is refused before anything is looked at", async () => {
  for (const params of [{}, { pid: 1, startedAt: 5 }, { pid: 0, startedAt: 5 }, { pid: -1, startedAt: 5 }, { pid: 100, startedAt: NOW, sig: "STOP" }, { pid: 100, startedAt: NOW, more: 1 }]) {
    await expect(mac.hands.prepare({ action: "process_signal", params })).rejects.toMatchObject({ status: 400 });
  }
  await expect(mac.hands.prepare({ action: "toString" as never, params: {} })).rejects.toMatchObject({ status: 400 });
});
