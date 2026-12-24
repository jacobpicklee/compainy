// When storage is scanned: a while after the start, every few hours, and what was cleaned again
// right after. The scan itself runs at low priority and gives way when the Mac is busy.
import type { Hands } from "../ops/index.ts";
import type { Part } from "../observe/inventory.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const EVERY = 6 * HOUR;
/** After one that was cut short, because the Mac was busy. */
const AGAIN = 20 * MINUTE;

export class Scans {
  private timer: Timer | null = null;
  private stopped = false;
  private running: Promise<unknown> = Promise.resolve();

  constructor(private options: { hands: Hands; changed: (part: Part) => void; now: () => number }) {}

  /** The last scan is kept, so a restart alone doesn't make a new one, unless that one was cut short. */
  start(delay = MINUTE) {
    const { hands, now } = this.options;
    const scanned = hands.storage?.reclaimable().map(({ scannedAt }) => scannedAt) ?? [];
    const last = scanned.length ? Math.min(...scanned) : 0;
    this.plan(Math.max(delay, last + EVERY - now()));
  }

  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    await Promise.race([this.running, Bun.sleep(2000)]);
  }

  private plan(wait: number) {
    if (this.stopped) return;
    this.timer = setTimeout(async () => this.plan((await this.scan()) ? EVERY : AGAIN), wait);
  }

  /** Whether it looked at everything it should. `only` measures those kinds again now. */
  async scan(only?: string[], fresh = Boolean(only)): Promise<boolean> {
    const { hands, changed } = this.options;
    if (!hands.storage || this.stopped) return true;
    const work = hands.storage.scan({ ...(only && { only }), fresh, onFound: () => !this.stopped && changed("reclaimable") });
    this.running = work.catch(() => {});
    try {
      const { stopped } = await work;
      // Also when a kind is empty now, which is never "found".
      if (!this.stopped) changed("reclaimable");
      return !stopped;
    } catch (error) {
      console.error("The basement couldn't scan the storage:", error);
      return false;
    }
  }
}
