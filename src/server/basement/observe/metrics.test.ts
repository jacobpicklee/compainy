import { expect, test } from "bun:test";
import { headline } from "./headline.ts";
import type { Reading } from "./mac.ts";
import { Meter } from "./metrics.ts";
import { GB, reading } from "./testing.ts";

const MB = 1024 ** 2;
/** Measures these one after the other, two seconds apart. */
function meter() {
  let next = reading();
  let at = 0;
  const meter = new Meter(() => next);
  return (more: Partial<Reading>, { passed = 2000, slept = 0 } = {}) => {
    next = reading(more);
    at += passed;
    return meter.measure({ wall: at + slept, steady: at }, 2000);
  };
}

test("CPU and network come from what happened between two readings", () => {
  const measure = meter();
  const wifi = (down: number, up: number) => new Map([["en0", { down, up }]]);
  expect(measure({ cpu: { busy: 100, idle: 100 }, network: wifi(1000, 1000) }).unknown).toEqual(["cpu", "network"]);
  const { metrics, unknown } = measure({ cpu: { busy: 125, idle: 175 }, network: wifi(5000, 2000) });
  expect(unknown).toEqual([]);
  expect(metrics).toMatchObject({ at: 4000, cpu: 0.25, network: { down: 2000, up: 500 } });
  // An interface that started over, or came up just now, says nothing about these two seconds.
  expect(measure({ cpu: { busy: 126, idle: 176 }, network: wifi(10, 2100).set("en1", { down: 9e9, up: 0 }) }).metrics.network).toEqual({ down: 0, up: 50 });
});

test("the counters may start over at 2^32", () => {
  const measure = meter();
  measure({ cpu: { busy: 2 ** 32 - 10, idle: 0 } });
  expect(measure({ cpu: { busy: 20, idle: 90 } }).metrics.cpu).toBe(0.25);
});

test("after a sleep there's a gap, not an average over the night", () => {
  const measure = meter();
  measure({ cpu: { busy: 1, idle: 1 } });
  measure({ cpu: { busy: 2, idle: 2 } });
  expect(measure({ cpu: { busy: 3, idle: 9 } }, { slept: 3_600_000 }).unknown).toEqual(["cpu", "network"]);
  const late = meter();
  late({ cpu: { busy: 1, idle: 1 } });
  expect(late({ cpu: { busy: 3, idle: 9 } }, { passed: 60_000 }).unknown).toEqual(["cpu", "network"]);
});

test("swap grows when it's clearly more than in the last minutes", () => {
  const measure = meter();
  const growing = (swap: number, passed = 2000) => measure({ swap }, { passed }).metrics.swap.growing;
  expect(growing(100 * MB)).toBe(false);
  expect(growing(110 * MB)).toBe(false);
  expect(growing(140 * MB)).toBe(true);
  expect(growing(140 * MB, 6 * 60_000)).toBe(false);
});

test("the headline says the worst thing first", () => {
  const say = (more: Partial<Reading>) => headline(new Meter(() => reading(more)).measure({ wall: 0, steady: 0 }, 2000).metrics);
  expect(say({})).toEqual({ headline: "All normal · 100 GB free · pressure normal", health: "good" });
  const memory = { ...reading().memory, pressure: "warn" as const };
  expect(say({ memory })).toEqual({ headline: "Memory pressure high · 100 GB free · pressure warn", health: "warn" });
  expect(say({ memory, disk: { total: 500e9, free: 9.5e9 } })).toEqual({ headline: "Disk critically low · 9.5 GB free · pressure warn", health: "bad" });
  expect(say({ swap: 5 * GB })).toEqual({ headline: "Swap high · 100 GB free · pressure normal · swap 5.4 GB", health: "warn" });
});
