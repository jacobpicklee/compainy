// What was measured, over time: the last hour sample by sample in memory, and before that a
// bucket a minute (a week) and a quarter of an hour (three months) in the database.
import type { MetricsHistory, Range, SeriesId, Thermal } from "../../../shared/basement.ts";
import { type BasementStore, type Bucket, MINUTE, QUARTER } from "../store.ts";
import type { Measured } from "./metrics.ts";

export const SERIES: SeriesId[] = ["cpu", "memory", "swap", "disk", "network", "gpu", "thermal", "self"];
const UNIT: Record<SeriesId, MetricsHistory["unit"]> = { cpu: "share", memory: "bytes", swap: "bytes", disk: "bytes", network: "bytes/s", gpu: "share", thermal: "level", self: "bytes" };
const LEVEL: Record<Thermal, number> = { nominal: 0, fair: 1, serious: 2, critical: 3 };

const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const RANGES: Record<Range, { span: number; step: number | null; from: "samples" | "minutes" | "quarters" }> = {
  // As far apart as the samples are.
  "5m": { span: 5 * MINUTE, step: null, from: "samples" },
  "1h": { span: HOUR, step: MINUTE, from: "minutes" },
  "24h": { span: DAY, step: 5 * MINUTE, from: "minutes" },
  "7d": { span: 7 * DAY, step: 30 * MINUTE, from: "minutes" },
  "30d": { span: 30 * DAY, step: 3 * HOUR, from: "quarters" },
  "90d": { span: 90 * DAY, step: 6 * HOUR, from: "quarters" },
};
export const RANGE_IDS = Object.keys(RANGES) as Range[];

/** An hour of samples two seconds apart. */
const SLOTS = 1800;
const WIDTH = SERIES.length + 1;

/** `disk` is what's free, `network` both ways together. NaN where nothing was measured. */
function values({ metrics, unknown }: Measured): number[] {
  const { cpu, memory, swap, disk, network, gpu, thermal, self } = metrics;
  return [unknown.includes("cpu") ? NaN : cpu, memory.used, swap.used, disk.free, unknown.includes("network") ? NaN : network.down + network.up, gpu ?? NaN, LEVEL[thermal], self];
}

export class History {
  // Rows of a time and every series, written round and round.
  private ring = new Float64Array(SLOTS * WIDTH);
  private next = 0;
  private count = 0;
  /** Everything before this is in the database. */
  private stored: number;

  constructor(private store: BasementStore, now: number) {
    this.stored = Math.floor(now / MINUTE) * MINUTE;
    // Those that ended while the server was off.
    store.closeQuarters(now);
  }

  add(measured: Measured) {
    this.ring.set([measured.metrics.at, ...values(measured)], this.next * WIDTH);
    this.next = (this.next + 1) % SLOTS;
    this.count = Math.min(this.count + 1, SLOTS);
  }

  /** Stores the minutes that are over. With `all`, also the one that isn't, before the server stops. */
  flush(now: number, all = false) {
    const until = all ? now + 1 : Math.floor(now / MINUTE) * MINUTE;
    if (until <= this.stored) return;
    this.store.addMinutes(SERIES.flatMap((series) => gather(this.samples(series, this.stored, until), MINUTE).map((bucket) => ({ ...bucket, series }))));
    if (Math.floor(until / QUARTER) > Math.floor(this.stored / QUARTER)) this.store.closeQuarters(until);
    this.stored = until;
  }

  read(series: SeriesId, range: Range, now: number): MetricsHistory {
    const { span, step: wanted, from: source } = RANGES[range];
    const start = now - span;
    let buckets: Omit<Bucket, "series">[];
    let step = wanted;
    if (source === "samples") {
      buckets = this.samples(series, start, now + 1);
      step = this.apart(start) ?? 2000;
    } else {
      const quarters = source === "quarters" ? this.store.buckets("quarters", series, start, now) : [];
      const after = quarters.length ? quarters.at(-1)!.at + QUARTER : start;
      buckets = [...quarters, ...this.store.buckets("minutes", series, Math.max(start, after), this.stored), ...this.samples(series, Math.max(start, this.stored), now + 1)];
    }
    const points = gather(buckets, step!).map(({ at, value, low, high, n }) => (n > 1 ? { at, value, low, high } : { at, value }));
    return { series, range, step: step!, unit: UNIT[series], points };
  }

  private samples(series: SeriesId, from: number, to: number): Omit<Bucket, "series">[] {
    const column = SERIES.indexOf(series) + 1;
    return this.times(from, to).flatMap(({ at, row }) => {
      const value = this.ring[row + column]!;
      return Number.isNaN(value) ? [] : [{ at, n: 1, value, low: value, high: value }];
    });
  }

  private times(from: number, to: number) {
    const found: { at: number; row: number }[] = [];
    for (let i = 0; i < this.count; i++) {
      const row = ((this.next - this.count + i + SLOTS) % SLOTS) * WIDTH;
      const at = this.ring[row]!;
      if (at >= from && at < to) found.push({ at, row });
    }
    return found;
  }

  /** How far apart the samples since `from` are at most, not counting gaps: 2 seconds, or 15 when nobody watched. */
  private apart(from: number): number | null {
    const times = this.times(from, Infinity).map(({ at }) => at);
    if (times.length < 2) return null;
    return times.some((at, i) => i > 0 && at - times[i - 1]! > 5000 && at - times[i - 1]! < 30_000) ? 15_000 : 2000;
  }
}

/** Puts buckets, oldest first, together into ones of `step`. */
function gather(buckets: Omit<Bucket, "series">[], step: number): Omit<Bucket, "series">[] {
  const result: Omit<Bucket, "series">[] = [];
  for (const { at: time, n, value, low, high } of buckets) {
    const at = Math.floor(time / step) * step;
    const last = result.at(-1);
    if (last?.at !== at) result.push({ at, n, value, low, high });
    else Object.assign(last, { n: last.n + n, value: (last.value * last.n + value * n) / (last.n + n), low: Math.min(last.low, low), high: Math.max(last.high, high) });
  }
  return result;
}
