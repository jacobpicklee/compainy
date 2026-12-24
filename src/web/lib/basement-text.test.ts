import { expect, test } from "bun:test";
import type { StartupItem } from "../../shared/basement.ts";
import { basementSnapshot } from "./basement-fixtures.ts";
import { canUndo, decided, inBreakerOrder, inUnit, left, linesOf, memory, rate, reachable, stepText, topOf, valueOf } from "./basement-text.ts";

const MB = 1024 ** 2, GB = 1024 ** 3;

test("memory is counted as Activity Monitor does", () => {
  expect([500 * 1024, 412 * MB, 1023.7 * MB, 1.9 * GB, 16 * GB, 11.64 * GB].map(memory)).toEqual(["500 KB", "412 MB", "1.0 GB", "1.9 GB", "16 GB", "11.6 GB"]);
});

test("speeds are counted as the network is sold", () => {
  expect([0, 148_000, 999_999, 14_000_000].map(rate)).toEqual(["0 KB/s", "148 KB/s", "1.0 MB/s", "14.0 MB/s"]);
});

test("every series says what it is now, also when it can't be measured", () => {
  const { metrics } = basementSnapshot();
  expect(valueOf("gpu", { metrics: { ...metrics, gpu: null } })).toBe("Not measured");
  expect(valueOf("swap", { metrics: { ...metrics, swap: { used: 0, growing: false } } })).toBe("None");
  expect(valueOf("thermal", { metrics: { ...metrics, thermal: "critical" } })).toBe("Too hot");
  expect(inUnit({ series: "thermal", unit: "level" }, 1.2)).toBe("Warm");
  // The disk is sold in decimal, and memory isn't.
  expect([inUnit({ series: "disk", unit: "bytes" }, 108e9), inUnit({ series: "memory", unit: "bytes" }, 8 * GB)]).toEqual(["108 GB", "8.0 GB"]);
});

test("a gap in the history is no line", () => {
  const points = [0, 10, 20, 60, 70].map((at) => ({ at, value: at }));
  const lines = linesOf({ points, step: 10 }, 0, 100, 100);
  expect(lines.map((line) => line.map(({ x }) => x))).toEqual([[0, 0.1, 0.2], [0.6, 0.7]]);
  expect(linesOf({ points, step: 10 }, 15, 65, 10)[0]).toEqual([{ x: 0.1, y: 1 }]);
});

test("shares and memory have a fixed scale, the others fit their highest point", () => {
  const { metrics } = basementSnapshot();
  const points = [{ at: 0, value: 5e6, high: 9e6 }];
  expect(topOf({ series: "cpu", unit: "share", points }, metrics)).toBe(1);
  expect(topOf({ series: "memory", unit: "bytes", points }, metrics)).toBe(metrics.memory.total);
  expect(topOf({ series: "network", unit: "bytes/s", points }, metrics)).toBeCloseTo(9.9e6);
});

test("says how far apart points are, and how long something still waits", () => {
  expect([2000, 60_000, 300_000, 3_600_000].map(stepText)).toEqual(["One point every 2 seconds", "One point every minute", "One point every 5 minutes", "One point every hour"]);
  expect([0, 30_000, 24 * 60_000, 7 * 3_600_000, 5 * 86_400_000].map((until) => left(until, 0))).toEqual(["any moment now", "in 1 min", "in 24 min", "in 7 hours", "in 5 days"]);
});

test("says who can reach a port", () => {
  const port = { port: 1, pid: null, program: "", protected: null };
  expect([["*", true], ["127.0.0.1", false], ["::1", false], ["100.101.102.103", false], ["192.168.1.2", false]].map(([address, open]) => reachable({ ...port, address: address as string, open: open as boolean })))
    .toEqual(["open to your network", "this Mac only", "this Mac only", "through Tailscale", "on 192.168.1.2"]);
});

test("a row of the logbook says who decided, and can be undone once and in time", () => {
  expect(decided({ decision: "refused", by: "discord" })).toBe("asked by you, on Discord, refused");
  const undo = { label: "", until: 10 };
  expect([canUndo({ undo, undone: false }, 5), canUndo({ undo, undone: false }, 11), canUndo({ undo, undone: true }, 5), canUndo({ undo: null, undone: false }, 5), canUndo({ undo: { ...undo, until: null }, undone: false }, 99)]).toEqual([true, false, false, false, true]);
});

test("what's wrong and the owner's own come first at the breakers, Apple's last", () => {
  const one = (name: string, change: Partial<StartupItem>): StartupItem => ({ id: name, name, kind: "launch_agent", program: null, on: true, from: "app", protected: null, orphan: false, root: false, disabledHere: false, ...change });
  const items = [one("d", { from: "apple" }), one("c", {}), one("b", { from: "owner" }), one("a", { from: "gone_app", orphan: true })];
  expect(inBreakerOrder(items).map(({ name }) => name)).toEqual(["a", "b", "c", "d"]);
});
