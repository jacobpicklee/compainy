import { describe, expect, test } from "bun:test";
import { checkAnswer, type Answer, type ItemToAnswer, type OrderToAnswer } from "./answer.ts";
import { counts, NOW, state } from "./fixture.ts";

const item = (id: string, more: Partial<ItemToAnswer> = {}): ItemToAnswer => ({ id, action: "app_quit", open: true, localOnly: false, admin: false, canAlways: true, bytes: 0, ...more });
const local = item("local", { action: "startup_disable", localOnly: true, canAlways: false });
const admin = item("admin", { action: "dns_flush", localOnly: true, admin: true, canAlways: false });
const order = (...items: ItemToAnswer[]): OrderToAnswer => ({ state: "pending", rev: 3, expiresAt: NOW + 1, items });
const room: Answer = { answer: "approve", rev: 3, via: "basement", loopback: false };
const discord: Answer = { ...room, via: "discord" };
const one = order(item("a"));

/** The reason it was refused, or what happens to the items. */
function result(of: OrderToAnswer, answer: Answer, now = state()) {
  const check = checkAnswer(of, answer, now);
  if (check.refused) {
    expect(check.refused.why).not.toMatch(/[{?]/);
    return check.refused.code;
  }
  const { approve, deny, waiting } = check;
  return `yes ${approve}; no ${deny}; waits ${waiting}`;
}
const yes = (ids: string) => `yes ${ids}; no ; waits `;
const no = (ids: string) => `yes ; no ${ids}; waits `;

test("where a yes may come from", () => {
  expect(result(one, room)).toBe(yes("a"));
  expect(result(one, discord)).toBe(yes("a"));
  for (const via of ["tech", "rule", "autopilot"] as const) expect(result(one, { ...room, via })).toBe("WRONG_PLACE");

  expect(result(order(local), room)).toBe(yes("local"));
  expect(result(order(local), discord)).toBe("WRONG_PLACE");
  expect(result(order(local), { ...discord, items: ["local"], loopback: true })).toBe("WRONG_PLACE");

  const here = state("assist", { localOnlyLoopback: true });
  expect(result(order(local), room, here)).toBe("WRONG_BROWSER");
  expect(result(order(local), { ...room, loopback: true }, here)).toBe(yes("local"));
  expect(result(one, room, here)).toBe(yes("a"));

  expect(result(order(admin), room)).toBe("PASSWORD_NEEDED");
  expect(result(order(admin), { ...room, passwordOk: true })).toBe(yes("admin"));
  expect(result(order(admin), { ...discord, passwordOk: true })).toBe("WRONG_PLACE");
  // Even if whoever stored the item forgot to say so.
  expect(result(order({ ...admin, localOnly: false }), { ...discord, passwordOk: true })).toBe("WRONG_PLACE");
});

test("a no always works, also while paused", () => {
  for (const now of [state(), state("observe", { paused: true, localOnlyLoopback: true })])
    for (const from of [room, discord]) for (const what of [item("x"), local, admin]) expect(result(order(what), { ...from, answer: "deny" }, now)).toBe(no(what.id));
  expect(result(one, room, state("assist", { paused: true }))).toBe("PAUSED_NO_YES");
});

test("an order that changed, was answered or is too old", () => {
  expect(result(one, { ...discord, rev: 2 })).toBe("STALE_ORDER");
  expect(result(one, { ...discord, rev: 4 })).toBe("STALE_ORDER");
  expect(result({ ...one, expiresAt: NOW }, room)).toBe("EXPIRED");
  expect(result({ ...one, state: "expired" }, room)).toBe("EXPIRED");
  for (const done of ["approved", "running", "done", "failed", "denied", "cancelled"] as const) expect(result({ ...one, state: done }, room)).toBe("ANSWERED");
  expect(result(order(item("a", { open: false })), room)).toBe("ANSWERED");
  expect(result(one, { ...room, items: ["b"] })).toBe("BAD_ITEM");
  expect(result(one, { ...room, items: [] })).toBe("BAD_ITEM");
});

test("a yes to all of it takes what this place may approve; a yes to one says why not", () => {
  const mixed = order(item("a"), local, item("b"), item("c", { open: false }));
  expect(result(mixed, discord)).toBe("yes a,b; no ; waits local");
  expect(result(mixed, { ...discord, items: ["a"] })).toBe(yes("a"));
  expect(result(mixed, { ...discord, items: ["a", "local"] })).toBe("WRONG_PLACE");
  expect(result(mixed, { ...discord, answer: "deny" })).toBe(no("a,local,b"));
});

describe("20 GB a day, counted again at the answer", () => {
  const files = (id: string) => item(id, { action: "files_trash", bytes: 15e9 });
  const after = state("assist", counts({ dayBytes: 15e9 }));
  test("another order ran in the meantime", () => {
    expect(result(order(files("a")), discord)).toBe(yes("a"));
    expect(result(order(files("a")), discord, after)).toBe("ASK_BYTES");
    expect(result(order(files("a")), { ...discord, items: ["a"] }, after)).toBe("ASK_BYTES");
    expect(result(order(files("a")), room, after)).toBe(yes("a"));
  });
  test("two on one order", () => {
    expect(result(order(files("a"), files("b")), discord)).toBe("yes a; no ; waits b");
    expect(result(order(files("a"), files("b")), room)).toBe(yes("a,b"));
  });
});

test("“Always allow” is for one thing that may be allowed for good", () => {
  const always = { ...discord, always: true };
  expect(result(one, always)).toBe(yes("a"));
  expect(result(order(item("a"), item("b")), always)).toBe("ALWAYS_ONE");
  expect(result(order(item("a"), item("b")), { ...always, items: ["b"] })).toBe(yes("b"));
  expect(result(order(item("a", { canAlways: false })), always)).toBe("ALWAYS_REFUSED");
  expect(result(order(local), { ...room, always: true })).toBe("ALWAYS_REFUSED");
});
