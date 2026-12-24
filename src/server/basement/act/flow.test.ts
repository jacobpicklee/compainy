import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { dirname } from "node:path";
import type { ActionRequest, WorkOrder } from "../../../shared/basement.ts";
import { NOW, PASSWORD, typed } from "../ops/pretend.ts";
import { Desk, FLUSH, quit, trash } from "./testing.ts";

const MINUTE = 60_000, DAY = 24 * 60 * MINUTE;
let desk: Desk;
const discord = { via: "discord" } as const, room = { via: "basement" } as const;
beforeEach(() => {
  desk = new Desk();
  desk.mac.app("com.spotify.client", 501);
  desk.mac.app("com.valvesoftware.steam", 502);
  desk.acting.setMode({ mode: "assist" }, "basement");
});
afterEach(() => desk.close());

/** What the tech asked for and now waits. */
async function waiting(...requests: Parameters<Desk["tech"]>[0][]): Promise<WorkOrder> {
  const { waiting } = await desk.tech(requests.flat());
  return waiting[0]!;
}
const running = () => desk.mac.state.apps.map(({ pid }) => pid);

test("proposed, approved, done, in the logbook, undone", async () => {
  const path = desk.mac.file("~/Downloads/old.dmg");
  const proposed = await desk.tech(trash(path));
  expect(proposed).toMatchObject({ ran: null, refused: [], waiting: [{ state: "pending", why: "It hasn't been used.", tier: "T2", proposedBy: "tech", rev: 1, localOnly: false, items: [{ text: "Move old.dmg to the Trash", detail: "~/Downloads/old.dmg", result: null, state: "pending" }] }] });
  expect(existsSync(path)).toBe(true);
  const order = await desk.acting.answer(proposed.waiting[0]!.id, { answer: "approve", rev: 1 }, room);
  expect(order).toMatchObject({ state: "done", answeredBy: "basement", items: [{ state: "done" }] });
  expect(existsSync(path)).toBe(false);
  // Everybody who listens hears of each step, and each has a number of its own.
  expect(desk.of("basement.order").map(({ order }) => [order.state, order.rev])).toEqual([["pending", 1], ["approved", 2], ["running", 3], ["done", 4]]);

  const row = desk.rows().at(-1)!;
  expect(row).toMatchObject({ tool: "files_trash", decision: "approved", by: "you", tier: "T2", undone: false, undo: { label: "Put ~/Downloads/old.dmg back" } });
  const undone = await desk.acting.undo(row.id);
  expect(undone).toMatchObject({ state: "done", proposedBy: "basement", items: [{ action: "files_put_back" }] });
  expect(existsSync(path)).toBe(true);
  expect(desk.acting.logbook.row(row.id)!.undone).toBe(true);
  expect(desk.of("basement.audit").findLast((event) => event.row.id === row.id)!.row.undone).toBe(true);
  expect(desk.acting.undo(row.id)).rejects.toThrow("undone already");
  expect(desk.acting.undo("a1")).rejects.toThrow("nothing to undo");
  expect(desk.acting.logbook.verify()).toBeNull();
});

test("a no works from everywhere, and an answer counts once", async () => {
  const order = await waiting(quit("com.spotify.client"));
  const both = await Promise.allSettled([1, 2].map(() => desk.acting.answer(order.id, { answer: "deny", rev: 1 }, discord)));
  expect(both.map(({ status }) => status)).toEqual(["fulfilled", "rejected"]);
  expect(desk.acting.order(order.id)).toMatchObject({ state: "denied", answeredBy: "discord", rev: 2 });
  expect(running()).toContain(501);
  expect(desk.rows().at(-1)).toMatchObject({ decision: "denied", by: "discord" });
  const other = await waiting(quit("com.spotify.client"));
  expect(desk.acting.answer(other.id, { answer: "approve", rev: 7 }, room)).rejects.toThrow("has changed");
  expect(desk.acting.answer("wo_nothing", { answer: "approve", rev: 1 }, room)).rejects.toThrow("isn't there");
});

test("some of it: the room leaves the rest out, Discord lets it wait", async () => {
  const paths = ["a", "b", "c"].map((name) => desk.mac.file(`~/Downloads/${name}`));
  const first = await waiting(paths.map((path) => trash(path)));
  const some = await desk.acting.answer(first.id, { answer: "approve", items: [first.items[1]!.id], rev: 1 }, discord);
  expect(some).toMatchObject({ state: "pending", items: [{ state: "pending" }, { state: "done" }, { state: "pending" }] });
  expect(paths.map((path) => existsSync(path))).toEqual([true, false, true]);
  const rest = await desk.acting.answer(first.id, { answer: "approve", items: [first.items[0]!.id], rev: some.rev }, room);
  expect(rest).toMatchObject({ state: "done", items: [{ state: "done" }, { state: "done" }, { state: "denied", result: "Left out" }] });
  expect(existsSync(paths[2]!)).toBe(true);
});

test("nobody answers for half an hour", async () => {
  const order = await waiting(quit("com.spotify.client"));
  (desk.acting as unknown as { expire(): void }).expire();
  expect(desk.acting.order(order.id).state).toBe("pending");
  desk.mac.state.now += 30 * MINUTE;
  (desk.acting as unknown as { expire(): void }).expire();
  expect(desk.acting.order(order.id).state).toBe("expired");
  expect(desk.acting.answer(order.id, { answer: "approve", rev: 2 }, room)).rejects.toThrow("expired");
});

test("what isn't the same any more is left alone", async () => {
  const path = desk.mac.file("~/Downloads/old.dmg");
  // Whoever runs the tests usually plays root's part, too.
  desk.mac.mac.root = 0;
  const [file, process, late] = [await waiting(trash(path)), await waiting({ action: "process_signal", params: { pid: 501, startedAt: NOW, sig: "TERM" } }), await waiting(quit("com.valvesoftware.steam"))];
  desk.mac.file("~/Downloads/old.dmg", "something else, and longer than before".repeat(500));
  expect(await desk.acting.answer(file.id, { answer: "approve", rev: 1 }, room)).toMatchObject({ state: "failed" });
  expect(existsSync(path)).toBe(true);
  // The same number is another process now.
  desk.mac.state.processes.set(501, { ...desk.mac.state.processes.get(501)!, startedUs: NOW * 1000 + 5_000_000 });
  const { state, items } = await desk.acting.answer(process.id, { answer: "approve", rev: 1 }, room);
  expect([state, items[0]!.result]).toEqual(["failed", expect.stringContaining("Nothing was done")]);
  // Protected since.
  desk.protect.add("com.valvesoftware.steam");
  expect((await desk.acting.answer(late.id, { answer: "approve", rev: 1 }, room)).items[0]!.result).toContain("became protected");
  expect(desk.rows().slice(-3).map(({ decision }) => decision)).toEqual(["failed", "failed", "failed"]);
});

test("always allow makes a rule, and the rule allows it the next time", async () => {
  const order = await waiting(quit("com.spotify.client"));
  expect(order.items[0]!.canAlways).toBe(true);
  await desk.acting.answer(order.id, { answer: "approve", always: true, rev: 1 }, discord);
  const [rule] = desk.acting.rules.view();
  expect(rule).toMatchObject({ on: true, proposed: false, madeVia: "discord", until: NOW + 7 * DAY });
  desk.mac.app("com.spotify.client", 601);
  const { ran, waiting: none } = await desk.tech(quit("com.spotify.client"));
  expect(none).toEqual([]);
  expect(ran).toMatchObject({ state: "done", answeredBy: "rule" });
  expect(running()).not.toContain(601);
  // It isn't among the work orders, but the owner is told, and can undo it.
  expect(desk.acting.shown().orders.some(({ id }) => id === ran!.id)).toBe(false);
  expect(desk.of("basement.notice").at(-1)!.notice.text).toContain("by your rule");
  const row = desk.rows().at(-1)!;
  expect(row).toMatchObject({ decision: "allowed", by: "rule", undo: { until: NOW + DAY } });
  desk.mac.state.installed.push({ bundleId: "com.spotify.client", path: "/Applications/Spotify.app" } as never);
  await desk.acting.undo(row.id);
  expect(desk.mac.state.launched).toEqual(["com.spotify.client"]);

  // Off, it doesn't. Neither when what it's about became protected before a start.
  desk.acting.rules.change(rule!.id, { on: false });
  desk.mac.app("com.spotify.client", 602);
  expect((await desk.tech(quit("com.spotify.client"))).waiting).toHaveLength(1);
  desk.acting.rules.change(rule!.id, { on: true });
  desk.protect.add("com.spotify.client");
  desk.acting.rules.check();
  expect(desk.acting.rules.view()[0]!.on).toBe(false);
  expect(desk.of("basement.notice").at(-1)!.notice).toMatchObject({ level: "warn", text: expect.stringContaining("turned off") });
  desk.acting.rules.remove(rule!.id);
  expect(desk.acting.rules.view()).toEqual([]);
});

test("the tech's rules wait for the owner", async () => {
  const rule = desk.acting.rules.propose({ effect: "auto", action: "app_quit", match: { bundleId: { eq: "com.spotify.client" } } });
  expect(rule).toMatchObject({ on: false, proposed: true });
  expect((await desk.tech(quit("com.spotify.client"))).ran).toBeNull();
  expect(() => desk.acting.rules.change(rule.id, { on: true })).toThrow("Only you");
  desk.acting.rules.change(rule.id, { accept: true });
  expect((await desk.tech(quit("com.spotify.client"))).ran).toMatchObject({ state: "done" });
  expect(() => desk.acting.rules.propose({ effect: "auto", action: "dns_flush" })).toThrow("password");
});

test("autopilot does what is safe by itself, and nothing else", async () => {
  expect(() => desk.acting.setMode({ mode: "autopilot" }, "discord")).toThrow("only be turned on in the basement");
  desk.acting.setMode({ mode: "autopilot" }, "basement");
  const path = desk.mac.file("~/Downloads/old.dmg");
  const result = await desk.tech([quit("com.spotify.client"), trash(path)]);
  expect(result).toMatchObject({ ran: { state: "done", items: [{ action: "app_quit" }] }, waiting: [{ state: "pending", items: [{ action: "files_trash" }] }] });
  expect(desk.of("basement.notice").at(-1)!.notice.text).toContain("on autopilot");
  desk.acting.setMode({ mode: "observe" }, "discord");
  expect((await desk.tech(quit("com.valvesoftware.steam"))).ran).toBeNull();
});

test("a safe kind of storage with something less safe in it isn't cleaned by itself", async () => {
  desk.acting.setMode({ mode: "autopilot" }, "basement");
  const item = (name: string, tier: "T1" | "T2") => ({ id: `it_0000000${tier.at(-1)}`, path: dirname(desk.mac.file(`~/Library/Caches/${name}/x`)), bytes: 5000, newest: null, tier, gated: false, denied: null });
  const clean: ActionRequest = { action: "storage_clean", params: { categoryIds: ["user_caches"] } };
  desk.mac.state.scanned.set("user_caches", [item("a", "T1"), item("b", "T2")]);
  expect(await desk.tech(clean)).toMatchObject({ ran: null, waiting: [{ tier: "T2" }] });
  desk.mac.state.scanned.set("user_caches", [item("c", "T1")]);
  desk.mac.state.now += 1;
  expect(await desk.tech({ ...clean, params: { categoryIds: ["user_caches"], itemIds: ["it_00000001"] } })).toMatchObject({ ran: { tier: "T1", state: "done" } });
});

test("paused, nothing runs, but no can be said", async () => {
  const [one, two] = [await waiting(quit("com.spotify.client")), await waiting(quit("com.valvesoftware.steam"))];
  desk.acting.setMode({ paused: true }, "discord");
  expect(desk.of("basement.mode").at(-1)).toMatchObject({ paused: true, mode: "assist" });
  expect(desk.acting.answer(one.id, { answer: "approve", rev: 1 }, room)).rejects.toThrow("paused");
  expect((await desk.tech(quit("com.spotify.client"))).refused).toEqual([{ text: expect.any(String), why: expect.stringContaining("paused") }]);
  expect(desk.click(quit("com.spotify.client"))).rejects.toThrow("paused");
  expect((await desk.acting.answer(two.id, { answer: "deny", rev: 1 }, discord)).state).toBe("denied");
  expect(running()).toEqual([501, 502]);
  desk.acting.setMode({ paused: false }, "discord");
  expect((await desk.acting.answer(one.id, { answer: "approve", rev: 1 }, room)).state).toBe("done");
});

test("what was approved just before the pause runs after it, if it isn't too late", async () => {
  const orders = [await waiting(quit("com.spotify.client")), await waiting(quit("com.valvesoftware.steam"))];
  // Both are in the line, and the button is pressed before the first starts.
  const answers = orders.map(({ id }) => desk.acting.answer(id, { answer: "approve", rev: 1 }, room));
  await Promise.resolve();
  desk.acting.setMode({ paused: true }, "basement");
  expect((await Promise.all(answers)).map(({ state }) => state)).toEqual(["approved", "approved"]);
  desk.acting.setMode({ paused: false }, "basement");
  await Bun.sleep(20);
  expect(orders.map(({ id }) => desk.acting.order(id).state)).toEqual(["done", "done"]);
});

test("the owner's click is the yes, for all of it or nothing", async () => {
  desk.protect.add("com.valvesoftware.steam");
  expect(desk.click([quit("com.spotify.client"), quit("com.valvesoftware.steam")])).rejects.toThrow("Precious is protected");
  await Bun.sleep(5);
  expect(running()).toEqual([501, 502]);
  expect(await desk.click(quit("com.spotify.client"))).toMatchObject({ state: "done", proposedBy: "basement" });
  expect(desk.click(quit("com.example.nothing"))).rejects.toThrow("isn't running");
  expect(desk.click({ action: "files_trash", params: { paths: ["~/.ssh/id"] } })).rejects.toThrow("never touches keys");
  expect(desk.click({ action: "nonsense" as never, params: {} })).rejects.toThrow("no action called");
});

test("something protected is refused and listed, and the owner can do it anyway once", async () => {
  desk.protect.add("com.valvesoftware.steam");
  const { refused } = await desk.tech(quit("com.valvesoftware.steam"));
  expect(refused[0]!.why).toContain("Precious is protected");
  const [refusal] = desk.acting.shown().refusals;
  expect(refusal).toMatchObject({ request: { action: "app_quit", params: { bundleId: "com.valvesoftware.steam" } } });
  expect(desk.rows().at(-1)).toMatchObject({ decision: "refused", by: "tech" });
  expect(desk.click([refusal!.request!, quit("com.spotify.client")], { override: true })).rejects.toThrow("one thing at a time");
  expect(await desk.click(refusal!.request!, { override: true })).toMatchObject({ state: "done", title: expect.stringContaining("Although it's protected") });
  expect(running()).toEqual([501]);
  desk.mac.app("com.valvesoftware.steam", 503);
  expect(desk.click(refusal!.request!)).rejects.toThrow("protected");
  // What is forbidden can't be, and isn't offered.
  await desk.tech(trash("~/.compainy/x"));
  expect(desk.acting.shown().refusals.at(-1)!.request).toBeUndefined();
  expect(desk.of("basement.notice").at(-1)!.notice.text).toContain("forbidden");
  expect(desk.click(trash("~/.compainy/x"), { override: true })).rejects.toThrow("compAIny's own");
});

test("the same thing isn't asked twice", async () => {
  const order = await waiting(quit("com.spotify.client"));
  const again = await desk.tech([quit("com.spotify.client"), quit("com.valvesoftware.steam")]);
  expect(again.waiting.map(({ id }) => id)).toEqual([order.id, expect.any(String)]);
  expect(again.waiting[1]!.items).toHaveLength(1);
});

test("what needs the password is only for the room, and denied from anywhere", async () => {
  const order = await waiting(FLUSH);
  expect(order).toMatchObject({ admin: true, localOnly: true });
  expect(order.items[0]!.detail).toContain("runs as root: /usr/bin/dscacheutil");
  expect(desk.acting.answer(order.id, { answer: "approve", rev: 1 }, discord)).rejects.toThrow("only be approved in the basement");
  expect(desk.acting.answer(order.id, { answer: "approve", rev: 1 }, room)).rejects.toThrow("needs your admin password");
  expect((await desk.acting.answer(order.id, { answer: "deny", rev: 1 }, discord)).state).toBe("denied");
  expect(desk.mac.state.asRoot).toEqual([]);
});

test("the password: used, overwritten, and nowhere to be found", async () => {
  const order = await desk.click(FLUSH);
  expect(order).toMatchObject({ state: "pending", admin: true });
  const bytes = typed();
  const done = await desk.acting.answerWithPassword(order.id, bytes, { rev: 1 }, room);
  expect(done).toMatchObject({ state: "done", answeredBy: "basement" });
  expect(bytes.every((byte) => byte === 0)).toBe(true);
  expect(desk.mac.state.asRoot.length).toBe(2);
  const everything = JSON.stringify([desk.events, desk.store.database.query("SELECT * FROM basement_audit").all(), desk.store.database.query("SELECT * FROM basement_jobs").all()]);
  expect(everything).not.toContain(PASSWORD);
  // Not for what needs none, nor for one that was answered, and the bytes go there too.
  const [plain, again] = [typed(), typed()];
  const other = await waiting(quit("com.spotify.client"));
  expect(desk.acting.answerWithPassword(other.id, plain, { rev: 1 }, room)).rejects.toThrow("doesn't need");
  expect(desk.acting.answerWithPassword(order.id, again, { rev: done.rev }, room)).rejects.toThrow("already answered");
  await Bun.sleep(1);
  expect([...plain, ...again].every((byte) => byte === 0)).toBe(true);
});

test("a wrong password three times locks it, also after a restart", async () => {
  const order = await desk.click(FLUSH);
  // An old version isn't worth a try, so it costs none.
  expect(desk.password(order.id, 9, "wrong")).rejects.toThrow("has changed");
  for (const n of [1, 2]) expect(desk.password(order.id, 1, "wrong")).rejects.toThrow(`(${n} of 3)`), await Bun.sleep(5);
  await expect(desk.password(order.id, 1, "wrong")).rejects.toThrow("Three wrong passwords");
  expect(desk.of("basement.notice").map(({ notice }) => [notice.level, notice.wrongPassword])).toEqual([1, 2, 3].map((n) => [n === 3 ? "crit" : "warn", { orderId: order.id, n }]));
  expect(desk.of("basement.notice").at(-1)!.notice.level).toBe("crit");
  await expect(desk.password(order.id, 1)).rejects.toThrow("locked");
  expect(desk.acting.order(order.id)).toMatchObject({ state: "pending", rev: 1 });
  desk.open();
  await expect(desk.click(FLUSH)).rejects.toThrow("locked until");
  expect(desk.acting.shown().permissions.at(-1)).toMatchObject({ name: "Admin actions", granted: false });
  desk.mac.state.now += 16 * MINUTE;
  expect((await desk.click(FLUSH)).state).toBe("pending");
  expect(desk.mac.state.asRoot).toEqual([]);
  expect(desk.rows().filter(({ tool }) => tool === "admin_password").map(({ decision }) => decision)).toEqual(["failed", "failed", "failed", "failed"]);
});

test("without a password for sudo, typing one proves nothing", async () => {
  desk.mac.state.open = true;
  const order = await desk.click(FLUSH);
  await expect(desk.password(order.id, 1)).rejects.toThrow("asks for no password");
  await expect(desk.click(FLUSH)).rejects.toThrow("NOPASSWD");
});

test("a crash halfway: done stays done, what can be done again is, the rest is told", async () => {
  const path = desk.mac.file("~/Downloads/old.dmg");
  const orders = [await waiting(trash(path)), await waiting(quit("com.spotify.client")), await waiting(quit("com.valvesoftware.steam")), await desk.click(FLUSH)];
  const { hands } = desk.mac;
  const run = hands.run;
  // The server is killed while each of these runs, the second one after it was done.
  for (const [i, order] of orders.slice(0, 3).entries()) {
    hands.run = (async (...args: Parameters<typeof run>) => (i === 1 && (await run.apply(hands, args)), new Promise(() => {}))) as typeof run;
    void desk.acting.answer(order.id, { answer: "approve", rev: 1 }, room);
    await Bun.sleep(20);
    expect(desk.acting.order(order.id).state).toBe("running");
    desk.open();
  }
  hands.run = run;
  desk.acting.start({ delay: 1e8 });
  await Bun.sleep(50);
  expect(orders.map(({ id }) => desk.acting.order(id).state)).toEqual(["failed", "done", "done", "pending"]);
  expect(desk.acting.order(orders[0]!.id).items[0]!.result).toContain("restarted while this ran");
  expect(existsSync(path)).toBe(true);
  expect(running()).toEqual([]);
  expect(desk.acting.shown().notices.at(-1)).toMatchObject({ level: "warn" });
  // Cut off after it was done, it can still be undone.
  const row = desk.rows().find(({ tool, decision }) => tool === "app_quit" && decision === "approved")!;
  expect(row.undo).not.toBeNull();
});

test("rules aren't judged before it's known what is protected", async () => {
  const rule = desk.acting.rules.propose({ effect: "auto", action: "app_quit", match: { bundleId: { eq: "com.spotify.client" } } });
  desk.acting.rules.change(rule.id, { accept: true });
  desk.protect.add("com.spotify.client");
  desk.ready = false;
  desk.acting.start({ delay: 1e8 });
  await Bun.sleep(50);
  expect(desk.acting.rules.view()[0]!.on).toBe(true);
  desk.protect.clear();
  desk.ready = true;
  await Bun.sleep(300);
  expect(desk.acting.rules.view()[0]!.on).toBe(true);
});

test("one thing at a time", async () => {
  const { hands } = desk.mac;
  const run = hands.run;
  let [now, most] = [0, 0];
  hands.run = (async (...args: Parameters<typeof run>) => {
    most = Math.max(most, ++now);
    await Bun.sleep(5);
    const outcome = await run.apply(hands, args);
    now--;
    return outcome;
  }) as typeof run;
  await Promise.all([desk.click(quit("com.spotify.client")), desk.click(quit("com.valvesoftware.steam")), desk.click(trash(desk.mac.file("~/a"), desk.mac.file("~/b")))]);
  expect([now, most]).toEqual([0, 1]);
});

test("more than 20 GB in a day is only approved in the room", async () => {
  const [a, b] = [desk.mac.file("~/Movies/a"), desk.mac.file("~/Movies/b")];
  const { hands } = desk.mac;
  const prepare = hands.prepare.bind(hands);
  hands.prepare = async (request) => ({ ...(await prepare(request)), frees: 15e9 });
  const [first, second] = [await waiting(trash(a)), await waiting(trash(b))];
  expect(first.localOnly).toBe(false);
  await desk.acting.answer(first.id, { answer: "approve", rev: 1 }, discord);
  expect(desk.acting.answer(second.id, { answer: "approve", rev: 1 }, discord)).rejects.toThrow("20 GB");
  expect((await desk.acting.answer(second.id, { answer: "approve", rev: 1 }, room)).state).toBe("done");
});

test("the notebook keeps the owner's word, and no secrets", () => {
  const { notebook } = desk.acting;
  const { entry } = notebook.add("Steam may always be quit.", "tech");
  expect(entry).toMatchObject({ reviewed: false, by: "tech" });
  expect(notebook.add("  steam may always be quit. ", "tech")).toEqual({ entry, added: false });
  expect(() => notebook.add("password = hunter22", "tech")).toThrow("password or a key");
  expect(() => notebook.add("x".repeat(601), "you")).toThrow("600");
  expect(notebook.change(entry.id, { reviewed: true }, "you").reviewed).toBe(true);
  expect(notebook.change(entry.id, { text: "Steam may be quit at night." }, "tech").reviewed).toBe(false);
  const mine = notebook.add("Never touch the Photos library.", "you").entry;
  expect(() => notebook.change(mine.id, { text: "Do." }, "tech")).toThrow("written by the owner");
  expect(() => notebook.remove(mine.id, "tech")).toThrow("written by the owner");
  expect(notebook.read().map(({ id }) => id)).toEqual([mine.id, entry.id]);
  expect(notebook.read({ q: "steam" })).toHaveLength(1);
  notebook.remove(entry.id, "you");
  expect(desk.of("basement.noteRemoved")).toHaveLength(1);
});

test("with pretend agents nothing happens to the Mac, and everything else does", async () => {
  await desk.close();
  desk = new Desk({ dryRun: true });
  desk.mac.app("com.spotify.client", 501);
  const order = await desk.click(quit("com.spotify.client"));
  expect(order).toMatchObject({ state: "done", items: [{ result: expect.stringContaining("Pretended") }] });
  expect(running()).toEqual([501]);
  await desk.acting.undo(desk.rows().at(-1)!.id);
  expect(desk.mac.state.launched).toEqual([]);
  const admin = await desk.click(FLUSH);
  expect((await desk.password(admin.id, 1, "anything")).state).toBe("done");
  expect(desk.mac.state.asRoot).toEqual([]);
});

test("the apps that run, and since when nobody looked at them", async () => {
  const watch = (desk.acting as unknown as { apps: { look(): Promise<void> } }).apps;
  desk.mac.state.apps[0]!.front = true;
  await watch.look();
  desk.mac.state.apps[0]!.front = false;
  desk.mac.state.now += 3 * 60 * MINUTE;
  desk.mac.state.apps[1]!.front = true;
  await watch.look();
  const process = { pid: 501, startedAt: NOW, name: "x", bundleId: null, kind: "process", idleHours: null } as never;
  expect(desk.acting.withApp(process)).toMatchObject({ kind: "app", bundleId: "com.spotify.client", idleHours: 3 });
  // Another process has the number now.
  expect(desk.acting.withApp({ ...(process as object), startedAt: 1 } as never)).toMatchObject({ kind: "process", idleHours: null });
});
