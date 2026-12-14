// What happens once a day or once a week, from a certain hour in this Mac's time zone. Only the
// day or the week it last happened in is stored. So a Mac that was asleep at that hour does it
// later, as long as it's still the same day or week, and the ones that were missed are over.
import type { Engine } from "./index.ts";

const keyOf = (what: string) => `daily:${what}`;
const dayOf = (time: number) => new Date(time).toDateString();
/** The Monday of that week. */
const weekOf = (time: number) => {
  const day = new Date(time);
  return dayOf(day.setDate(day.getDate() - ((day.getDay() + 6) % 7)));
};

/** When it may happen on that day or after, or null if it has happened. */
function due(engine: Engine, what: string, day: string, hour: number): number | null {
  if (engine.store.get(keyOf(what)) === day) return null;
  // Counted from now, because the tests have a clock of their own.
  return Date.now() + new Date(day).setHours(hour) - engine.now();
}

/** When it may happen today, which can be over already, or null if it has happened. */
export const dailyDue = (engine: Engine, what: string, hour: number) => due(engine, what, dayOf(engine.now()), hour);
/** The same for this week, from Monday on. */
export const weeklyDue = (engine: Engine, what: string, hour: number) => due(engine, what, weekOf(engine.now()), hour);

export const markDaily = (engine: Engine, what: string) => engine.store.set(keyOf(what), dayOf(engine.now()));
export const markWeekly = (engine: Engine, what: string) => engine.store.set(keyOf(what), weekOf(engine.now()));
