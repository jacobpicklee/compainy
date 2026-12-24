import { expect, test } from "bun:test";
import { condition, conditionText, holdsNow } from "./conditions.ts";
import { machine, NOW } from "./fixture.ts";
import type { Condition } from "./types.ts";

const GB = 1024 ** 3;
const { machine: mac } = machine({ diskFreeShare: 0.1, diskFree: 50 * GB, swap: 3 * GB, pressure: "warn", ownerActive: true, idleHours: { "com.spotify.client": 3 } });
const { machine: unknown } = machine({});
const holds = (when: Condition, now = NOW, of = mac, app: string | undefined = "com.spotify.client") => holdsNow(condition.parse(when), app, of, now);
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).getTime();
const YES: Condition = { ownerActive: true }, NO: Condition = { ownerActive: false }, WHO: Condition = { idleHours: 1 };

test("numbers, pressure and use", () => {
  const free = (op: "<" | "<=" | ">" | ">=" | "==", value: number) => holds({ metric: { name: "diskFreePercent", op, value } });
  expect([free("<", 15), free("<=", 10), free(">", 10), free(">=", 10), free("==", 10)]).toEqual([true, true, false, true, true]);
  expect(holds({ metric: { name: "diskFreeGb", op: ">=", value: 60 } })).toBe(false);
  expect(holds({ metric: { name: "swapGb", op: ">", value: 2 } })).toBe(true);
  expect(holds({ metric: { name: "pressure", op: ">=", value: "warn" } })).toBe(true);
  expect(holds({ metric: { name: "pressure", op: "==", value: "critical" } })).toBe(false);
  expect([holds(YES), holds(NO), holds({ noProtectedBuild: true }), holds({ noProtectedBuild: false })]).toEqual([true, false, true, false]);
  expect([holds({ idleHours: 2 }), holds({ idleHours: 4 })]).toEqual([true, false]);
});

test("a full disk is known, and 0", () => {
  const { machine: full } = machine({ diskFreeShare: 0, diskFree: 0 });
  expect(holds({ metric: { name: "diskFreePercent", op: "<", value: 5 } }, NOW, full)).toBe(true);
  expect(holds({ metric: { name: "diskFreeGb", op: "<", value: 5 } }, NOW, full)).toBe(true);
});

test("what isn't known stays so", () => {
  for (const when of [YES, WHO, { not: YES }, ...(["diskFreePercent", "diskFreeGb", "swapGb"] as const).map((name) => ({ metric: { name, op: "<" as const, value: 1 } })), { metric: { name: "pressure" as const, op: "==" as const, value: "normal" as const } }])
    expect(holds(when, NOW, unknown)).toBeNull();
  expect(holdsNow(WHO, undefined, mac, NOW)).toBeNull();
  expect(holdsNow(WHO, "constructor", mac, NOW)).toBeNull();
  const unsure: Condition = { not: { idleHours: 1 } };
  const some = (when: Condition) => holdsNow(when, "com.other", mac, NOW);
  expect([some({ all: [YES, unsure] }), some({ all: [NO, unsure] }), some({ all: [YES, YES] })]).toEqual([null, false, true]);
  expect([some({ any: [YES, unsure] }), some({ any: [NO, unsure] }), some({ any: [NO, NO] })]).toEqual([true, null, false]);
  expect(some({ not: NO })).toBe(true);
});

test("times, also over midnight", () => {
  const night = { timeWindow: { days: ["sat" as const], from: "22:00", to: "02:00" } };
  // The 26th is a Saturday.
  expect([holds(night, at(26, 23)), holds(night, at(27, 1, 30)), holds(night, at(28, 1)), holds(night, at(26, 1)), holds(night, at(26, 12))]).toEqual([true, true, false, false, false]);
  expect(holds({ timeWindow: { from: "09:00", to: "18:00" } })).toBe(true);
  expect(holds({ timeWindow: { days: ["sat", "sun"], from: "09:00", to: "18:00" } })).toBe(false);
  expect(holds({ timeWindow: { from: "10:01", to: "18:00" } })).toBe(false);
});

test("only what is written right", () => {
  for (const wrong of [{}, { all: [] }, { not: YES, all: [YES] }, { idleHours: -1 }, { timeWindow: { from: "9:00", to: "24:00" } }, { metric: { name: "pressure", op: ">", value: 2 } }, { metric: { name: "cpu", op: ">", value: 2 } }])
    expect(condition.safeParse(wrong).success).toBe(false);
});

test("in words", () => {
  const all: Condition = {
    all: [{ any: [YES, NO] }, { not: { noProtectedBuild: true } }, { noProtectedBuild: false }, { timeWindow: { days: ["sat", "sun"], from: "22:00", to: "02:00" } }, { timeWindow: { from: "09:00", to: "10:00" } }, { metric: { name: "diskFreePercent", op: "<", value: 15 } }, { metric: { name: "pressure", op: "==", value: "critical" } }],
  };
  expect(conditionText(all)).toBe(
    "(you are at the Mac or you aren't at the Mac) and (it's not so that no protected build runs) and a protected build runs and it's between 22:00 and 02:00 (sat, sun) and it's between 09:00 and 10:00 and the disk's free share is under 15% and memory pressure is critical",
  );
});
