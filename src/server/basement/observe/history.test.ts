import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync } from "node:fs";
import { tempFolder } from "../../engine/testing.ts";
import { Store } from "../../store.ts";
import { BasementStore, KEEP, MINUTE, QUARTER } from "../store.ts";
import { History } from "./history.ts";
import type { Measured } from "./metrics.ts";
import { reading } from "./testing.ts";

let home: string, store: Store, kept: BasementStore;
beforeEach(() => {
  home = tempFolder();
  store = new Store(home);
  kept = new BasementStore(store);
});
afterEach(() => {
  store.close();
  rmSync(home, { recursive: true });
});

// A whole number of quarters, so buckets are easy to count.
const START = 2_000_000 * QUARTER;
const sample = (at: number, cpu: number | null): Measured => {
  const { swap, cpu: _, ...rest } = reading();
  return { unknown: cpu === null ? ["cpu"] : [], metrics: { ...rest, at, cpu: cpu ?? 0, swap: { used: swap, growing: false }, network: { down: 3, up: 1 } } };
};

test("the last minutes are there sample by sample, and gaps stay gaps", () => {
  const history = new History(kept, START);
  history.add(sample(START, null));
  history.add(sample(START + 2000, 0.5));
  history.add(sample(START + 80_000, 0.1));
  history.add(sample(START + 82_000, 0.2));
  const { points, unit } = history.read("cpu", "5m", START + 82_000);
  expect(unit).toBe("share");
  expect(points.map(({ value }) => value)).toEqual([0.5, 0.1, 0.2]);
  expect(history.read("network", "5m", START + 82_000).points[0]!.value).toBe(4);
  expect(history.read("disk", "5m", START + 82_000).points).toHaveLength(4);
  history.add(sample(START + 97_000, 0.2));
  expect(history.read("cpu", "5m", START + 97_000).step).toBe(15_000);
});

test("minutes keep the least and the most, and go on after a restart in the middle of one", () => {
  const first = new History(kept, START);
  first.add(sample(START + 1000, 0.1));
  first.add(sample(START + 3000, 0.3));
  first.flush(START + 4000, true);
  const second = new History(kept, START + 30_000);
  second.add(sample(START + 31_000, 0.8));
  second.flush(START + MINUTE);
  second.add(sample(START + MINUTE + 1000, 0.5));
  const { points, step } = second.read("cpu", "1h", START + MINUTE + 2000);
  expect(step).toBe(MINUTE);
  expect(points).toEqual([{ at: START, value: expect.closeTo(0.4), low: 0.1, high: 0.8 }, { at: START + MINUTE, value: 0.5 }]);
});

test("quarters of an hour are made from minutes, and last longer", () => {
  const history = new History(kept, START);
  for (let minute = 0; minute < 32; minute++) {
    history.add(sample(START + minute * MINUTE + 1000, minute / 100));
    history.flush(START + (minute + 1) * MINUTE);
  }
  const quarters = kept.buckets("quarters", "cpu", 0, Infinity);
  expect(quarters.map(({ at, n, low, high }) => [at - START, n, low, high])).toEqual([[0, 15, 0, 0.14], [QUARTER, 15, 0.15, 0.29]]);
  // What isn't in a quarter yet is still counted, once.
  const month = history.read("cpu", "30d", START + 32 * MINUTE).points;
  expect(month).toHaveLength(1);
  expect(month[0]!.value).toBeCloseTo(0.155);

  kept.prune(START + KEEP.minutes + QUARTER);
  expect(kept.buckets("minutes", "cpu", 0, Infinity)).toHaveLength(17);
  expect(kept.buckets("quarters", "cpu", 0, Infinity)).toHaveLength(2);
  kept.prune(START + KEEP.quarters + 2 * QUARTER);
  expect(kept.buckets("quarters", "cpu", 0, Infinity)).toEqual([]);
});

test("every range has a step of its own", () => {
  const history = new History(kept, START);
  const steps = (["5m", "1h", "24h", "7d", "30d", "90d"] as const).map((range) => history.read("self", range, START).step / 1000);
  expect(steps).toEqual([2, 60, 300, 1800, 10_800, 21_600]);
});
