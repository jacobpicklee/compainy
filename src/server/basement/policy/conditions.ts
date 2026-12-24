// A rule's conditions, such as "when the app wasn't used for 8 hours".
import { z } from "zod";
import type { Compare, Condition, Machine } from "./types.ts";

const DAYS = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"] as const;
const PRESSURES = ["normal", "warn", "critical"] as const;
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, "a time is written like 22:30.");
const op = z.enum(["<", "<=", ">", ">=", "=="]);

export const condition: z.ZodType<Condition> = z.lazy(() =>
  z.union([
    z.strictObject({ all: z.array(condition).min(1) }),
    z.strictObject({ any: z.array(condition).min(1) }),
    z.strictObject({ not: condition }),
    z.strictObject({ idleHours: z.number().min(0).max(24 * 90) }),
    z.strictObject({ timeWindow: z.strictObject({ days: z.array(z.enum(DAYS)).min(1).max(7).optional(), from: time, to: time }) }),
    z.strictObject({
      metric: z.union([
        z.strictObject({ name: z.enum(["diskFreePercent", "diskFreeGb", "swapGb"]), op, value: z.number() }),
        z.strictObject({ name: z.literal("pressure"), op, value: z.enum(PRESSURES) }),
      ]),
    }),
    z.strictObject({ noProtectedBuild: z.boolean() }),
    z.strictObject({ ownerActive: z.boolean() }),
  ]),
);

const inner = (when: Condition): Condition[] | null => ("all" in when ? when.all : "any" in when ? when.any : "not" in when ? [when.not] : null);

/** At most 3 deep and 10 checks, so a person can still read it. */
export function isReadable(when: Condition): boolean {
  let checks = 0;
  const deep = (node: Condition): number => {
    const below = inner(node);
    if (!below) return ++checks && 0;
    return 1 + Math.max(...below.map(deep));
  };
  return deep(when) <= 3 && checks <= 10;
}

const compare = (a: number, how: Compare, b: number) =>
  how === "<" ? a < b : how === "<=" ? a <= b : how === ">" ? a > b : how === ">=" ? a >= b : a === b;

const minutes = (text: string) => Number(text.slice(0, 2)) * 60 + Number(text.slice(3));

/** Whether it holds now, or null when that can't be known, such as how long an app wasn't used. "Not" of unknown stays unknown. */
export function holdsNow(when: Condition, bundleId: string | undefined, machine: Machine, now: number): boolean | null {
  const below = inner(when)?.map((one) => holdsNow(one, bundleId, machine, now));
  if ("all" in when) return below!.includes(false) ? false : below!.includes(null) ? null : true;
  if ("any" in when) return below!.includes(true) ? true : below!.includes(null) ? null : false;
  if ("not" in when) return below![0] === null ? null : !below![0];
  if ("idleHours" in when) return bundleId && Object.hasOwn(machine.idleHours, bundleId) ? machine.idleHours[bundleId]! >= when.idleHours : null;
  if ("noProtectedBuild" in when) return !machine.protectedBuild === when.noProtectedBuild;
  if ("ownerActive" in when) return machine.ownerActive === null ? null : machine.ownerActive === when.ownerActive;
  if ("timeWindow" in when) {
    const { days, from, to } = when.timeWindow;
    const date = new Date(now), at = date.getHours() * 60 + date.getMinutes();
    const on = (day: number) => !days || days.includes(DAYS[day]!);
    if (minutes(from) <= minutes(to)) return at >= minutes(from) && at <= minutes(to) && on(date.getDay());
    return at >= minutes(from) ? on(date.getDay()) : at <= minutes(to) && on((date.getDay() + 6) % 7);
  }
  const { metric } = when;
  if (metric.name === "pressure") return machine.pressure && compare(PRESSURES.indexOf(machine.pressure), metric.op, PRESSURES.indexOf(metric.value));
  const GB = 1024 ** 3;
  const value =
    metric.name === "diskFreePercent" ? machine.diskFreeShare && machine.diskFreeShare * 100 : (metric.name === "diskFreeGb" ? machine.diskFree : machine.swap);
  if (value === null) return null;
  return compare(metric.name === "diskFreePercent" ? value : value / GB, metric.op, metric.value);
}

const COMPARE: Record<Compare, string> = { "<": "is under", "<=": "is at most", ">": "is over", ">=": "is at least", "==": "is" };
const METRIC = { diskFreePercent: ["the disk's free share", "%"], diskFreeGb: ["the disk's free space", " GB"], swapGb: ["swap", " GB"], pressure: ["memory pressure", ""] } as const;

/** In words, to go after "when". */
export function conditionText(when: Condition): string {
  if ("all" in when) return when.all.map(nested).join(" and ");
  if ("any" in when) return when.any.map(nested).join(" or ");
  if ("not" in when) return `it's not so that ${nested(when.not)}`;
  if ("idleHours" in when) return `it hasn't been used for ${when.idleHours} hours`;
  if ("noProtectedBuild" in when) return when.noProtectedBuild ? "no protected build runs" : "a protected build runs";
  if ("ownerActive" in when) return when.ownerActive ? "you are at the Mac" : "you aren't at the Mac";
  if ("timeWindow" in when) {
    const { days, from, to } = when.timeWindow;
    return `it's between ${from} and ${to}${days ? ` (${days.join(", ")})` : ""}`;
  }
  const [what, unit] = METRIC[when.metric.name];
  return `${what} ${COMPARE[when.metric.op]} ${when.metric.value}${unit}`;
}
const nested = (when: Condition) => (inner(when) ? `(${conditionText(when)})` : conditionText(when));
