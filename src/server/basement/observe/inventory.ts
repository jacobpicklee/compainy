// What's on this Mac and changes slowly. Every source is looked at now and then, one at a time,
// and stored as a new version when something about it changed.
import { createHash } from "node:crypto";
import { stat } from "node:fs/promises";
import type { BasementEventBody } from "../../../shared/basement.ts";
import type { BasementStore, Change, Found, Item } from "../store.ts";
import { type Run, runner, Unavailable } from "./run.ts";

export type Part = Extract<BasementEventBody, { type: "basement.changed" }>["parts"][number];

export interface Source<T extends Item = Item> {
  id: string;
  /** What the website has to load again when it changes. */
  part: Part;
  /** How often, in milliseconds. */
  every: number;
  /** For all of it. Each command has its own limit too. */
  timeout: number;
  /** Folders. When something is put in or taken out of one, it's looked at soon. */
  watch?: string[];
  /** Fields that change all the time, so they don't make a new version. */
  passing?: string[];
  look(look: Look): Promise<T[]>;
  /** How a change is told, or null when it isn't worth telling. Without it, none is. */
  tell?: (kind: Change["kind"], item: T, before: T | null) => string | null;
}
export interface Look {
  run: Run;
  /** What another source found last, which may be nothing. */
  last<T extends Item>(source: string): T[];
}

const MINUTE = 60_000;
/** Two seconds after a watched folder changed: an installer writes several files. */
const SETTLE = 2000;
const CHECK = 5000;

export interface InventoryOptions {
  store: BasementStore;
  sources: Source[];
  /** The Mac is short of memory or hot, so what isn't urgent waits. */
  busy: () => boolean;
  changed: (part: Part) => void;
  /** How long after the start the first look is. */
  delay?: number;
}

export class Inventory {
  private stopping = new AbortController();
  private timer: Timer | null = null;
  private due = new Map<string, number>();
  private modified = new Map<string, number>();
  private queue: Promise<unknown> = Promise.resolve();
  private cache = new Map<string, Found | null>();
  /** How long each source took the last time, in milliseconds. */
  readonly took = new Map<string, number>();

  constructor(private options: InventoryOptions) {}

  start() {
    const tick = async () => {
      await this.round();
      if (!this.stopping.signal.aborted) this.timer = setTimeout(tick, CHECK);
    };
    this.timer = setTimeout(tick, this.options.delay ?? 20_000);
  }

  async stop() {
    this.stopping.abort();
    if (this.timer) clearTimeout(this.timer);
    await this.queue;
  }

  found<T extends Item>(source: string): Omit<Found, "items"> & { items: T[] } | null {
    if (!this.cache.has(source)) this.cache.set(source, this.options.store.found(source));
    return this.cache.get(source) as (Omit<Found, "items"> & { items: T[] }) | null;
  }

  /** Looks at everything behind these parts again now, whatever the Mac is doing. */
  async rescan(parts: Part[]) {
    await Promise.all(this.options.sources.filter(({ part }) => parts.includes(part)).map((source) => this.look(source)));
  }

  /** Looks at what is due. */
  async round() {
    await this.watch();
    for (const source of this.options.sources) {
      if (this.stopping.signal.aborted) return;
      const now = Date.now();
      const last = this.found(source.id);
      const soon = this.due.get(source.id);
      const asked = soon !== undefined && now >= soon;
      if (!asked && last && now - last.checkedAt < source.every) continue;
      if (last && this.options.busy()) continue;
      await this.look(source);
    }
  }

  private async watch() {
    for (const { id, watch = [] } of this.options.sources) {
      for (const folder of watch) {
        const time = await stat(folder).then((found) => found.mtimeMs, () => 0);
        const before = this.modified.get(folder);
        this.modified.set(folder, time);
        if (before !== undefined && before !== time) this.due.set(id, Date.now() + SETTLE);
      }
    }
  }

  /** One after the other, so they never pile up. */
  private look(source: Source): Promise<void> {
    const next = this.queue.then(() => this.lookNow(source));
    this.queue = next.catch(() => {});
    return next;
  }

  private async lookNow(source: Source) {
    if (this.stopping.signal.aborted) return;
    this.due.delete(source.id);
    const started = performance.now();
    const before = this.found(source.id);
    const late = AbortSignal.timeout(source.timeout);
    let items: Item[] | null = null;
    let unavailable: string | null = null;
    try {
      const run = runner(AbortSignal.any([this.stopping.signal, late]));
      items = await source.look({ run, last: (id) => (this.found(id)?.items ?? []) as never });
      items.sort((a, b) => (a.key < b.key ? -1 : a.key > b.key ? 1 : 0));
      if (late.aborted) throw new Unavailable("It took too long.");
    } catch (error) {
      items = null;
      unavailable = error instanceof Unavailable ? error.message : "Something went wrong while looking.";
      if (!(error instanceof Unavailable)) console.error(`The basement couldn't look at ${source.id}:`, error);
    }
    // Stopped halfway, so what it found means nothing.
    if (this.stopping.signal.aborted) return;
    const now = Date.now();
    this.took.set(source.id, performance.now() - started);
    // What was there before stays, next to why it's old.
    const kept = items ?? before?.items ?? [];
    const hash = hashOf(kept, unavailable, source.passing);
    // The first time isn't news. Neither is what comes back after a failure at the start.
    const changes = items && before && (before.items.length > 0 || !before.unavailable) ? differences(source, before.items, items, now) : [];
    const isNew = this.options.store.putFound(source.id, hash, { checkedAt: now, items: kept, unavailable }, changes);
    this.cache.delete(source.id);
    if (isNew) this.options.changed(source.part);
  }
}

const without = (item: Item, fields: string[]) => Object.fromEntries(Object.entries(item).filter(([field]) => !fields.includes(field)));
const hashOf = (items: Item[], unavailable: string | null, passing: string[] = []) =>
  createHash("sha256").update(JSON.stringify([unavailable, items.map((item) => without(item, passing))])).digest("hex");

function differences(source: Source, before: Item[], after: Item[], at: number): Change[] {
  const { tell, passing } = source;
  if (!tell) return [];
  const old = new Map(before.map((item) => [item.key, item]));
  const found: Change[] = [];
  const add = (kind: Change["kind"], item: Item, was: Item | null) => {
    const text = tell(kind, item, was);
    if (text) found.push({ at, source: source.id, kind, key: item.key, text });
  };
  for (const item of after) {
    const was = old.get(item.key);
    old.delete(item.key);
    if (!was) add("added", item, null);
    else if (hashOf([was], null, passing) !== hashOf([item], null, passing)) add("changed", item, was);
  }
  for (const item of old.values()) add("removed", item, null);
  return found;
}

export const every = { minutes: (n: number) => n * MINUTE, hours: (n: number) => n * 60 * MINUTE, days: (n: number) => n * 24 * 60 * MINUTE };
