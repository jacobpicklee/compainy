// Turns readings of the Mac into the numbers the room shows.
import type { Metrics } from "../../../shared/basement.ts";
import { Clock, type Now } from "./clock.ts";
import type { Reading } from "./mac.ts";

/** Swap grows when it's this much more than it was at any time in these last minutes. */
const GROWTH = 32 * 1024 ** 2;
const WINDOW = 5 * 60_000;

/** What couldn't be measured this time, so that history keeps a gap and not a zero. */
export type Unknown = "cpu" | "network";
export interface Measured {
  metrics: Metrics;
  unknown: Unknown[];
}

export class Meter {
  private clock = new Clock();
  private last: Reading | null = null;
  private swaps: { at: number; used: number }[] = [];

  constructor(private read: () => Reading) {}

  measure(now: Now, every: number): Measured {
    const next = this.read();
    const seconds = this.clock.tick(now, every);
    const last = this.last;
    this.last = next;
    const cpu = last && seconds !== null ? share(last.cpu, next.cpu) : null;
    const network = last && seconds !== null ? speed(last.network, next.network, seconds) : null;
    const unknown: Unknown[] = [];
    if (cpu === null) unknown.push("cpu");
    if (network === null) unknown.push("network");
    const { load, memory, swap, disk, gpu, thermal, self } = next;
    return {
      unknown,
      metrics: { at: now.wall, cpu: cpu ?? 0, load, memory, swap: { used: swap, growing: this.growing(now.wall, swap) }, disk, network: network ?? { down: 0, up: 0 }, gpu, thermal, self },
    };
  }

  private growing(at: number, used: number): boolean {
    this.swaps = this.swaps.filter((swap) => at - swap.at < WINDOW);
    const least = Math.min(used, ...this.swaps.map((swap) => swap.used));
    this.swaps.push({ at, used });
    return used - least >= GROWTH;
  }
}

function share(last: Reading["cpu"], next: Reading["cpu"]): number | null {
  // The counters have 32 bits, so once in a while they start over.
  const since = (from: number, to: number) => (to - from + 2 ** 32) % 2 ** 32;
  const [busy, idle] = [since(last.busy, next.busy), since(last.idle, next.idle)];
  return busy + idle === 0 ? null : busy / (busy + idle);
}

function speed(last: Reading["network"], next: Reading["network"], seconds: number): Metrics["network"] {
  const total = { down: 0, up: 0 };
  for (const [name, now] of next) {
    const before = last.get(name);
    if (!before) continue;
    // Less than before means that the interface started over.
    for (const way of ["down", "up"] as const) if (now[way] >= before[way]) total[way] += (now[way] - before[way]) / seconds;
  }
  return total;
}
