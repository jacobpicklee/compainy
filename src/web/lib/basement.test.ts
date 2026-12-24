import { expect, test } from "bun:test";
import type { MetricsHistory } from "../../shared/basement.ts";
import { basementEvent, basementSnapshot, NOW, order, row } from "./basement-fixtures.ts";
import { applyEvent, applyLive, change, mergeAudit, pendingOrders, refresh, techOf } from "./basement.ts";

test("an event is applied once, and only the basement's own", () => {
  const state = basementSnapshot();
  const next = applyEvent(state, basementEvent(11, { type: "basement.mode", mode: "observe", paused: true }));
  expect(next).toMatchObject({ mode: "observe", paused: true, seq: 11 });
  expect(applyEvent(next, basementEvent(11, { type: "basement.mode", mode: "assist", paused: false }))).toBe(next);
  expect(applyEvent(state, { ...basementEvent(11, { type: "basement.newConversation" }), companyId: "co" })).toBe(state);
});

test("an older version of a work order doesn't replace a newer one", () => {
  const state = basementSnapshot({ orders: [order({ rev: 3, state: "done" })] });
  expect(change(state, { type: "basement.order", order: order({ rev: 2 }) })).toBe(state);
  expect(change(state, { type: "basement.order", order: order({ rev: 4, state: "failed" }) }).orders).toMatchObject([{ rev: 4, state: "failed" }]);
});

test("old answered orders go, but never one that waits", () => {
  let state = basementSnapshot({ orders: [order({ id: "waits", at: 0 })] });
  for (let i = 0; i < 30; i++) state = change(state, { type: "basement.order", order: order({ id: `o${i}`, state: "done", at: NOW + i }) });
  expect(state.orders).toHaveLength(21);
  expect(pendingOrders(state).map(({ id }) => id)).toEqual(["waits"]);
  expect(state.orders.some(({ id }) => id === "o0")).toBe(false);
});

test("something nobody here knows changes nothing but the position", () => {
  const state = basementSnapshot();
  expect(applyEvent(state, basementEvent(11, { type: "basement.fromTheFuture" } as never))).toEqual({ ...state, seq: 11 });
});

test("a new look takes only what changed, and never an older cage", () => {
  const cage = [{ id: "c", name: "", from: "", at: 0, bytes: 0, root: true }];
  const state = basementSnapshot({ paused: true, cage, seq: 12 });
  const snapshot = basementSnapshot({ paused: false, volumes: [], seq: 11 });
  expect(refresh(state, snapshot, ["volumes", "cage"])).toEqual({ ...state, volumes: [] });
  expect(refresh(state, { ...snapshot, seq: 12 }, ["cage"]).cage).toEqual([]);
});

test("the logbook has each row once, the newest first and as it is now", () => {
  const rows = mergeAudit([row("b", 2), row("a", 1)], [row("c", 3), row("a", 1, { undone: true })]);
  expect(rows.map(({ id, undone }) => [id, undone])).toEqual([["c", false], ["b", false], ["a", true]]);
});

test("measurements add a point to the last hour when one is due", () => {
  const cpu: MetricsHistory = { series: "cpu", range: "1h", step: 60_000, unit: "share", points: [{ at: NOW - 3_700_000, value: 0.5 }, { at: NOW - 30_000, value: 0.1 }] };
  const gpu: MetricsHistory = { ...cpu, series: "gpu" };
  const state = basementSnapshot({ series: [cpu, gpu] });
  const at = (ms: number) => ({ metrics: { ...state.metrics, at: ms, cpu: 0.7, gpu: null }, headline: "Busy", health: "warn" as const });
  const soon = applyLive(state, at(NOW));
  expect(soon).toMatchObject({ headline: "Busy", health: "warn", metrics: { cpu: 0.7 }, processes: state.processes });
  expect(soon.series[0]).toBe(cpu);
  const [first, second] = applyLive(state, at(NOW + 30_000)).series;
  // The one from more than an hour ago is gone, and what can't be measured gets no point.
  expect(first!.points).toEqual([{ at: NOW - 30_000, value: 0.1 }, { at: NOW + 30_000, value: 0.7 }]);
  expect(second).toBe(gpu);
});

test("the tech waits at the help desk only while something waits", () => {
  const { tech } = basementSnapshot();
  const waits = { orders: [order()], tech, paused: false };
  expect(techOf(waits).state).toBe("waiting");
  expect(techOf({ ...waits, tech: { ...tech, state: "acting" } }).state).toBe("acting");
  expect(techOf({ ...waits, paused: true })).toMatchObject({ state: "idle", doing: "Paused by you" });
  expect(techOf({ orders: [order({ state: "done" })], tech: { ...tech, state: "waiting" }, paused: false }).state).toBe("idle");
});
