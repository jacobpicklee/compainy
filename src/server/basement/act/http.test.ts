import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type { AuditRow, BasementSnapshot, NoteEntry, WorkOrder } from "../../../shared/basement.ts";
import { until, World } from "../../engine/testing.ts";
import { startServer } from "../../http.ts";
import { Basement } from "../index.ts";
import { FakeTable, reading } from "../observe/testing.ts";
import { PASSWORD, type PretendMac, pretendMac } from "../ops/pretend.ts";
import { FLUSH, quit } from "./testing.ts";

setDefaultTimeout(60_000);

const KEY = "k".repeat(43);
let world: World, mac: PretendMac, basement: Basement, server: ReturnType<typeof startServer>, base: string;
beforeEach(async () => {
  world = await World.create();
  mac = pretendMac();
  mac.state.now = Date.now();
  mac.app("com.spotify.client", 501);
  mkdirSync(join(mac.home, ".t3/projects/tool"), { recursive: true });
  const table = new FakeTable({ pid: process.pid, uid: process.getuid!(), path: "/opt/bun" }, { pid: 77, uid: process.getuid!(), path: "/opt/tool", cwd: join(mac.home, ".t3/projects/tool") });
  basement = new Basement({ store: world.store, home: world.home, userHome: mac.home, table, delay: 1e8, read: () => reading(), sources: [], hands: () => mac.hands });
  basement.start();
  server = startServer({ engine: world.engine, basement, port: 0, key: KEY });
  base = `http://127.0.0.1:${server.port}`;
  await until("the protected set", () => basement.guard.ready);
});
afterEach(async () => {
  await server.stop(true);
  await basement.stop();
  mac.stop();
  await world.destroy();
});

async function ask<T>(method: string, path: string, body?: unknown, headers: Record<string, string> = {}): Promise<{ status: number; data: T }> {
  const response = await fetch(`${base}/api/basement${path}`, {
    method, headers: { authorization: `Bearer ${KEY}`, ...headers }, ...(body !== undefined && { body: body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : JSON.stringify(body) }),
  });
  return { status: response.status, data: (response.status === 204 ? null : await response.json()) as T };
}
const sudo = (order: { id: string; rev: number }, password = PASSWORD, headers: Record<string, string | null> = {}) => {
  const all = { origin: base, "content-type": "application/octet-stream", "x-card-rev": String(order.rev), ...headers };
  return ask<WorkOrder & { error?: string }>("POST", `/orders/${order.id}/sudo`, new TextEncoder().encode(password), Object.fromEntries(Object.entries(all).filter((one): one is [string, string] => one[1] !== null)));
};

test("a click, the logbook, and undo", async () => {
  const { data: order } = await ask<WorkOrder>("POST", "/actions", { items: [quit("com.spotify.client")] });
  expect(order).toMatchObject({ state: "done", items: [{ text: "Quit client" }] });
  expect(mac.state.apps).toEqual([]);
  const { data: snapshot } = await ask<BasementSnapshot>("GET", "");
  expect(snapshot).toMatchObject({ orders: [{ id: order.id }], audit: [{ tool: "app_quit", by: "you" }], happenings: [{ who: "you", kind: "done" }] });
  const { data: found } = await ask<AuditRow[]>("GET", "/audit?q=app%20quit");
  expect(found.map(({ id }) => id)).toEqual([snapshot.audit[0]!.id]);
  expect((await ask("GET", `/audit?before=${found[0]!.at}`)).data).toEqual([]);
  mac.state.installed.push({ bundleId: "com.spotify.client", path: "/Applications/Spotify.app" } as never);
  expect((await ask("POST", `/undo/${found[0]!.id}`)).data).toMatchObject({ state: "done" });
  expect((await ask("POST", `/undo/${found[0]!.id}`)).status).toBe(409);
  expect((await ask("POST", "/actions", { items: [] })).status).toBe(400);
});

test("a refusal says why, and is an event", async () => {
  const { status, data } = await ask<{ error: string }>("POST", "/actions", { items: [{ action: "files_trash", params: { paths: ["~/.t3/projects/tool/x"] } }] });
  // It isn't even there, but that isn't told: only that it's protected.
  expect([status, data.error]).toEqual([409, expect.stringContaining("Protected (")]);
  expect((await ask<BasementSnapshot>("GET", "")).data.refusals).toHaveLength(1);
});

test("the password comes from the room's own page, as bytes, for an order that needs it", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const { data: order } = await ask<WorkOrder>("POST", "/actions", { items: [FLUSH] });
  expect(order).toMatchObject({ state: "pending", admin: true });
  expect((await ask("POST", `/orders/${order.id}`, { answer: "approve", rev: order.rev })).status).toBe(409);
  for (const [headers, status] of [
    [{ origin: null }, 403], [{ origin: "https://evil.example" }, 403], [{ "sec-fetch-site": "cross-site" }, 403], [{ authorization: "Bearer nope" }, 401],
    [{ "content-type": "application/json" }, 415], [{ "x-card-rev": null }, 400], [{ "x-card-rev": "9" }, 409], [{ "x-items": "it_other" }, 409],
  ] as const) expect([headers, (await sudo(order, PASSWORD, headers)).status]).toEqual([headers, status]);
  expect((await sudo(order, "x".repeat(2000))).status).toBe(413);
  expect((await sudo({ id: "wo_none", rev: 1 })).status).toBe(404);
  // None of these was a try.
  expect(mac.state.lock).toBeNull();
  const wrong = await sudo(order, "hunter2hunter2");
  expect(wrong).toMatchObject({ status: 403, data: { error: "That password is wrong (1 of 3)." } });
  const right = await sudo(order, PASSWORD, { "x-items": order.items[0]!.id });
  expect(right.data).toMatchObject({ state: "done" });
  const kept = JSON.stringify([log.mock.calls, world.store.events("basement", 0, 1000), world.store.database.query("SELECT * FROM basement_audit").all()]);
  for (const secret of [PASSWORD, "hunter2"]) expect(kept).not.toContain(secret);
  log.mockRestore();
});

test("mode, settings, rules and the notebook", async () => {
  expect((await ask("POST", "/mode", { mode: "autopilot" })).status).toBe(204);
  expect((await ask("POST", "/mode", { mode: "yolo" })).status).toBe(400);
  expect((await ask("PATCH", "/settings", { quietHours: "22:00-07:00", idleQuitHours: 4 })).status).toBe(204);
  expect((await ask("PATCH", "/settings", { quietHours: "at night" })).status).toBe(400);
  const rule = basement.acting.rules.propose({ effect: "ask", action: "app_quit" });
  expect((await ask("PATCH", `/rules/${rule.id}`, { accept: true })).data).toMatchObject({ on: true, proposed: false });
  expect((await ask("DELETE", `/rules/${rule.id}`)).status).toBe(204);
  expect((await ask("DELETE", `/rules/${rule.id}`)).status).toBe(404);
  const { data: entry } = await ask<NoteEntry>("POST", "/notebook", { text: "The NAS sleeps at night." });
  expect((await ask("PATCH", `/notebook/${entry.id}`, { text: "The NAS never sleeps." })).data).toMatchObject({ by: "you", reviewed: true });
  const { data: snapshot } = await ask<BasementSnapshot>("GET", "");
  expect(snapshot).toMatchObject({ mode: "autopilot", settings: { quietHours: "22:00-07:00", idleQuitHours: 4, maxNoticesPerHour: 6 }, rules: [], notebook: [{ text: "The NAS never sleeps." }] });
  expect(snapshot.permissions.map(({ name }) => name)).toEqual(["Helper", "Full Disk Access", "Admin actions"]);
  expect((await ask("DELETE", `/notebook/${entry.id}`)).status).toBe(204);
});
