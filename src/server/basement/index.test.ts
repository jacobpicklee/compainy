import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { KEY_PROTOCOL, SOCKET_PROTOCOL } from "../../shared/auth.ts";
import { BASEMENT, type BasementEventBody, type BasementLive, type BasementSnapshot, type MetricsHistory, type ProcessDetail } from "../../shared/basement.ts";
import type { CompanyEvent, ServerMessage } from "../../shared/types.ts";
import { until, World } from "../engine/testing.ts";
import { startServer } from "../http.ts";
import { Basement } from "./index.ts";
import type { Source } from "./observe/inventory.ts";
import type { Reading } from "./observe/mac.ts";
import { type PretendMac, pretendMac } from "./ops/pretend.ts";
import { FakeTable, GB, reading } from "./observe/testing.ts";

setDefaultTimeout(60_000);

const KEY = "k".repeat(43);
const headers = { authorization: `Bearer ${KEY}` };
let world: World, userHome: string, table: FakeTable, basement: Basement, server: ReturnType<typeof startServer>;
let mac: PretendMac;
let busy: number, more: Partial<Reading>, looks: number;

const source = (id: string, part: Source["part"], items: () => object[]): Source => ({ id, part, every: 1e9, timeout: 5000, look: async () => (looks++, items() as never) });
beforeEach(async () => {
  world = await World.create();
  userHome = join(world.home, "owner");
  mkdirSync(join(userHome, ".t3/projects/tool"), { recursive: true });
  [busy, more, looks] = [0, {}, 0];
  table = new FakeTable(
    { pid: process.pid, uid: process.getuid!(), path: "/opt/bun", used: { memory: 0.1 * GB }, sockets: [{ kind: "listening", port: 4600, address: "127.0.0.1" }] },
    { pid: 10, uid: process.getuid!(), path: "/Applications/Big.app/Contents/MacOS/Big", used: { memory: GB } },
    { pid: 11, uid: process.getuid!(), parent: 10, path: "/opt/tool", cwd: join(userHome, ".t3/projects/tool"), used: { memory: 0.5 * GB } },
  );
  mac = pretendMac();
  basement = new Basement({
    store: world.store,
    hands: () => mac.hands,
    home: world.home,
    userHome,
    table,
    delay: 1e8,
    read: () => reading({ cpu: { busy: (busy += 25), idle: busy * 3 }, ...more }),
    sources: [
      source("ports", "ports", () => [{ key: "a", port: 80, address: "*", pid: 11, program: "tool", path: "/opt/tool" }]),
      source("volumes", "volumes", () => [{ key: "d", name: "Data", mount: "/", used: 1, total: 2, free: 1, startup: true }]),
      source("security", "locks", () => [{ key: "filevault", locked: false }]),
      source("startup", "startup", () => [{ key: "com.compainy.server", name: "x", kind: "launch_agent", program: "/bin/sh", on: true, from: "owner", orphan: false, root: false, plist: join(world.home, "x.plist") }]),
      source("hardware", "drawers", () => [{ key: "Mac", name: "Mac", value: "mini" }]),
    ],
  });
  basement.start();
  server = startServer({ engine: world.engine, basement, port: 0, key: KEY });
});
afterEach(async () => {
  await server.stop(true);
  await basement.stop();
  mac.stop();
  await world.destroy();
});

const ask = async <T>(path: string, options: RequestInit = {}): Promise<T> => (await fetch(`http://127.0.0.1:${server.port}/api/basement${path}`, { headers, ...options })).json() as Promise<T>;
const post = <T>(path: string, body: unknown) => ask<T>(path, { method: "POST", body: JSON.stringify(body) });

test("the snapshot has the Mac's numbers, its processes and what was found", async () => {
  await post("/rescan", { parts: ["ports", "volumes", "locks", "startup", "drawers", "guarded"] });
  const snapshot = await ask<BasementSnapshot>("");
  expect(snapshot).toMatchObject({ headline: "All normal · 100 GB free · pressure normal", health: "good", mode: "observe", paused: false, orders: [], seq: expect.any(Number) });
  expect(snapshot.series).toHaveLength(8);
  expect(snapshot.processes.map(({ name, protected: guard }) => [name, guard?.guardedId ?? null])).toEqual([
    ["Big", "needs:/Applications/Big.app"],
    ["tool", "project:tool"],
    ["compAIny", "compainy"],
    ["System, not measured one by one", null],
  ]);
  expect(snapshot.processes.at(-1)).toMatchObject({ measured: false, memory: expect.closeTo(6.4 * GB, -3) });
  // The free space is measured all the time, so it isn't as old as the rest.
  expect(snapshot.volumes).toEqual([{ name: "Data", mount: "/", used: 1, total: 500e9, free: 100e9 }]);
  expect(snapshot.ports).toEqual([{ port: 80, address: "every address", pid: 11, program: "tool", open: true, protected: expect.objectContaining({ guardedId: "project:tool" }) }]);
  expect(snapshot.locks[0]).toMatchObject({ id: "filevault", locked: false, sinceFirstSeen: true });
  expect(snapshot.startup[0]).toMatchObject({ id: "com.compainy.server", protected: { guardedId: "compainy" } });
  expect(snapshot.drawers.find(({ id }) => id === "hardware")!.rows).toEqual([{ name: "Mac", value: "mini" }]);
  expect(snapshot.drawers.find(({ id }) => id === "brew")).toMatchObject({ unavailable: "Not looked at yet." });
});

test("the snapshot says how Discord stands, and the website hears when that changes", async () => {
  expect(basement.snapshot().discord).toBeNull();
  const after = world.store.lastSeq();
  basement.onDiscord({ channel: "tech-support", connected: true });
  expect((await ask<BasementSnapshot>("")).discord).toEqual({ channel: "tech-support", connected: true });
  await until("the event", () => world.store.events(BASEMENT, after, 100).some(({ body }) => body.type === "basement.changed" && body.parts.includes("discord")));
});

test("history, one process, and what isn't there", async () => {
  await until("a rate", () => basement.read("cpu", "5m").points.length > 0);
  expect(await ask<MetricsHistory>("/history?series=cpu&range=5m")).toMatchObject({ series: "cpu", unit: "share", points: [{ value: 0.25 }] });
  expect(await ask<object>("/history?series=nothing&range=5m")).toHaveProperty("error");
  expect(await ask<ProcessDetail>("/processes/11")).toMatchObject({ name: "tool", cwd: join(userHome, ".t3/projects/tool"), parents: ["Big", "launchd"], ports: [], signedBy: null });
  expect(await ask<ProcessDetail>(`/processes/${process.pid}`)).toMatchObject({ ports: [{ port: 4600, open: false, address: "127.0.0.1" }] });
  table.add({ pid: 11, startedAt: 5 });
  expect(await ask<object>("/processes/11")).toEqual({ error: "That process isn't running any more." });
  expect(await ask<object>("/processes/x")).toHaveProperty("error");
  expect(await post<object>("/rescan", { parts: ["everything"] })).toHaveProperty("error");
  expect((await fetch(`http://127.0.0.1:${server.port}/api/basement`)).status).toBe(401);
});

test("the owner protects something and takes it away again", async () => {
  await post("/rescan", { parts: ["guarded"] });
  const entry = await post<{ id: string }>("/guarded", { add: { name: "Mine", path: "/opt/mine" } });
  expect(basement.protects({ kind: "path", path: "/opt/mine/x" })).toMatchObject({ code: "manual", guardedId: entry.id });
  expect(await ask<object>(`/guarded/${encodeURIComponent(entry.id)}`, { method: "DELETE" })).toEqual({});
  expect(basement.protects({ kind: "path", path: "/opt/mine/x" })).toBeNull();
  expect(await ask<object>("/guarded/macos", { method: "DELETE" })).toHaveProperty("error");
  // A process that started just now is found when it's asked about.
  table.add({ pid: 12, parent: 11, path: "/opt/new" });
  expect(basement.protects({ kind: "process", pid: 12 })).toMatchObject({ code: "descendant" });
});

test("a socket gets the events it missed, and then what is measured until it leaves", async () => {
  const changed: BasementEventBody = { type: "basement.changed", parts: ["drawers"] };
  const after = world.store.lastSeq();
  world.store.emit(BASEMENT, changed);
  const [events, live, errors]: [CompanyEvent[], BasementLive[], string[]] = [[], [], []];
  const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols: [SOCKET_PROTOCOL, KEY_PROTOCOL + KEY] } as never);
  socket.onmessage = ({ data }) => {
    const message = JSON.parse(data as string) as ServerMessage;
    if (message.type === "basement.live") live.push(message.live);
    else if (message.type === "error") errors.push(message.error);
    else if (message.event.companyId) events.push(message.event);
  };
  await until("open", () => socket.readyState === WebSocket.OPEN);
  const subscribe = (companyId: string) => socket.send(JSON.stringify({ type: "subscribe", companyId, after }));
  subscribe(BASEMENT);
  await until("two measurements", () => live.length >= 3);
  expect(events[0]).toMatchObject({ companyId: BASEMENT, body: changed });
  // At once with the processes, and then the numbers more often than those.
  expect(live[0]!.processes!.length).toBeGreaterThan(0);
  expect(live.some(({ processes }) => !processes)).toBe(true);

  // In another room, nothing comes from the basement.
  subscribe(world.company.id);
  await until("the company", () => events.some(({ companyId }) => companyId === world.company.id) || errors.length || !(basement as unknown as { listeners: Set<unknown> }).listeners.size);
  const before = live.length;
  await Bun.sleep(2500);
  expect(live).toHaveLength(before);
  expect(errors).toEqual([]);
  socket.close();
});

test("what changes together is told once, and the first look doesn't wait for a quiet Mac", async () => {
  const after = world.store.lastSeq();
  more = { memory: { ...reading().memory, pressure: "critical" } };
  await basement.inventory.round();
  expect(looks).toBe(5);
  const told = () => world.store.events(BASEMENT, after, 100);
  await until("the event", () => told().length);
  const parts = told().flatMap(({ body }) => (body.type === "basement.changed" ? body.parts : []));
  expect(new Set(parts).size).toBe(parts.length);
  expect(parts).toContain("ports");
});

test("one that couldn't open is closed, and the rest of the server works", async () => {
  const other = startServer({ engine: world.engine, port: 0, key: KEY });
  const response = await fetch(`http://127.0.0.1:${other.port}/api/basement`, { headers });
  expect(response.status).toBe(503);
  expect((await fetch(`http://127.0.0.1:${other.port}/api/companies`, { headers })).status).toBe(200);
  await other.stop(true);
});

test("a failure is logged once, and measuring goes on", async () => {
  const log = spyOn(console, "error").mockImplementation(() => {});
  const { stop, start } = await import("./observe/beat.ts").then(({ Beat }) => {
    let runs = 0;
    const beat = new Beat(() => 5, () => {
      if (++runs < 4) throw new Error("no");
    });
    return { start: () => (beat.start(), until("runs", () => runs > 5)), stop: () => beat.stop() };
  });
  await start();
  stop();
  expect(log).toHaveBeenCalledTimes(1);
  log.mockRestore();
});

test("this Mac can really be measured", async () => {
  const real = new Basement({ store: world.store, home: world.home, userHome, sources: [], hands: () => mac.hands });
  const { metrics, processes } = real.snapshot();
  expect(metrics.memory.total).toBeGreaterThan(GB);
  expect(metrics.disk.free).toBeGreaterThan(0);
  expect(processes.length).toBeGreaterThan(0);
  await real.stop();
});
