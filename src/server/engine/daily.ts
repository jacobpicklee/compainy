// What happens once a day, from a certain hour in this Mac's time zone. Only the day it last
// happened is stored. So a Mac that was asleep at that hour does it later the same day, and days
// that were missed are over.
import type { Engine } from "./index.ts";

const keyOf = (what: string) => `daily:${what}`;
const dayOf = (time: number) => new Date(time).toDateString();

/** When it may happen today, which can be over already, or null if it has happened. */
export function dailyDue(engine: Engine, what: string, hour: number): number | null {
  const now = engine.now();
  if (engine.store.get(keyOf(what)) === dayOf(now)) return null;
  // Counted from now, because the tests have a clock of their own.
  return Date.now() + new Date(now).setHours(hour, 0, 0, 0) - now;
}

export const markDaily = (engine: Engine, what: string) => engine.store.set(keyOf(what), dayOf(engine.now()));
