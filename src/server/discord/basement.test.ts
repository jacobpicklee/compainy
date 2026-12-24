import { afterEach, beforeEach, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import { BASEMENT, type BasementSnapshot, type Said, type WorkOrder } from "../../shared/basement.ts";
import { sample } from "../../web/dev/basement-sample.ts";
import { Desk, FLUSH, quit, trash } from "../basement/act/testing.ts";
import { until, World } from "../engine/testing.ts";
import type { Button } from "./api.ts";
import type { Addresses, Downstairs } from "./basement.ts";
import { Bot } from "./bot.ts";
import { onlyInRoom, orderCard } from "./cards.ts";
import { COMMANDS, storage, top } from "./commands.ts";
import { techFace } from "./face.ts";
import { isQuiet } from "./notices.ts";
import { looksSecret, withoutTokens } from "./secrets.ts";
import { OWNER, press, Pretend, refused } from "./testing.ts";

setDefaultTimeout(40_000);

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const SPOTIFY = "com.spotify.client", STEAM = "com.valvesoftware.steam";
const DOOR = { button: { url: "https://mac.example.ts.net/basement/orders", label: "Open the basement" } };

let world: World;
let desk: Desk;
let discord: Pretend;
let bot: Bot;
let basement: Downstairs;
let heard: [text: string, via: string][];
let stopped: number;
let addresses: Addresses;

beforeEach(async () => {
  world = await World.create();
  desk = new Desk({ store: world.store });
  // Noon by this Mac's clock, wherever it is.
  desk.mac.state.now = new Date(2026, 11, 24, 12).getTime();
  desk.mac.app(SPOTIFY, 501);
  desk.mac.app(STEAM, 502);
  desk.acting.setMode({ mode: "assist" }, "basement");
  [heard, stopped] = [[], 0];
  addresses = { shared: "https://mac.example.ts.net", local: "http://127.0.0.1:4600" };
  // Only what he hears. That he answers is in basement/tech/tech.test.ts.
  const tech: Downstairs["tech"] = {
    say(text, via) {
      heard.push([text, via]);
      const said: Said = { id: crypto.randomUUID(), at: Date.now(), from: "you", text, via };
      world.store.emit(BASEMENT, { type: "basement.said", said });
      return said;
    },
    newConversation: () => world.store.emit(BASEMENT, { type: "basement.newConversation" }),
    stop: () => void stopped++,
  };
  const snapshot = () => ({ ...sample(desk.mac.state.now, []), ...desk.acting.shown(), seq: 0 }) as BasementSnapshot;
  basement = { acting: desk.acting, tech, snapshot };
  discord = new Pretend();
  discord.now = () => desk.mac.state.now;
  connect();
  await bot.idle();
});
afterEach(async () => {
  await bot.stop();
  await desk.close();
  await world.destroy();
});

function connect() {
  bot = new Bot({ engine: world.engine, discord, basement, addresses: async () => addresses, now: () => desk.mac.state.now, retryMs: 20 });
  bot.ready();
}
const later = (ms: number) => void (desk.mac.state.now += ms);
const channel = () => discord.places.find(({ name }) => name === "tech-support")!.id;
/** What is in the channel, without the hello. */
const posts = () => discord.posts.filter((post) => post.channel === channel() && !post.content.startsWith("Hi! I'm"));
const last = () => posts().at(-1)!;
const labels = (post: { buttons?: Button[] }) => (post.buttons ?? []).map(({ label }) => label);
const idOf = (buttons: Button[] | undefined, label: string) => (buttons!.find((button) => button.label === label) as { id: string }).id;
const write = async (text: string, author?: string) => {
  bot.said(discord.write(channel(), text, author));
  await bot.idle();
};
async function waiting(...requests: Parameters<Desk["tech"]>[0][]): Promise<WorkOrder> {
  const order = (await desk.tech(requests.flat())).waiting[0]!;
  await bot.idle();
  return order;
}
async function click(label: string, post = last(), by = OWNER) {
  await bot.pressed(press, by, post.id, idOf(post.buttons, label));
  await bot.idle();
}
const command = async (name: string, choice?: string, by = OWNER) => {
  await bot.command(press, by, channel(), name, choice);
  await bot.idle();
  return discord.replies.at(-1)!;
};
const answers = (text: string, via: Said["via"] = "discord") => world.store.emit(BASEMENT, { type: "basement.said", said: { id: crypto.randomUUID(), at: 0, from: "tech", text, via } });
const running = () => desk.mac.state.apps.map(({ pid }) => pid);
const notice = async (level: "info" | "warn" | "crit", text: string) => {
  desk.acting.records.notice(level, text);
  await bot.idle();
};

// ---- The channel and the conversation

test("the tech has a channel in a category of its own, once, with commands", async () => {
  const place = () => discord.places.filter(({ name }) => name === "tech-support");
  expect(discord.places.find(({ id }) => id === place()[0]!.parent)!.name).toBe("Basement");
  expect(discord.posts.filter(({ content }) => content.includes("tech support for this Mac"))).toMatchObject([{ as: "Ozzie", channel: channel() }]);
  expect(discord.commands).toEqual(COMMANDS);
  await bot.stop();
  discord.commands = [];
  connect();
  await bot.idle();
  expect(place()).toHaveLength(1);
  expect(posts()).toEqual([]);
  expect(discord.commands).toEqual([]);
  expect(techFace(false).equals(techFace(true))).toBe(false);
});

test("commands that are refused don't keep the rest from working", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await bot.stop();
  discord.places = [];
  discord.setCommands = async () => {
    throw refused(403, 50001);
  };
  connect();
  await bot.idle();
  expect(warn).toHaveBeenCalledTimes(1);
  await write("Hello");
  expect(heard).toEqual([["Hello", "discord"]]);
  warn.mockRestore();
});

test("the owner's words go to the tech, and what he answers to them comes back", async () => {
  await write("Not for you", "666");
  await write("Why is it slow?");
  expect(heard).toEqual([["Why is it slow?", "discord"]]);
  answers("Only for the room", "basement");
  answers("Nobody asked", null);
  answers(`Because of Steam.\n\n${"word ".repeat(700)}`);
  await bot.idle();
  expect(posts()).toHaveLength(2);
  expect(posts()[0]).toMatchObject({ as: "Ozzie", content: expect.stringContaining("Because of Steam.") });
  for (const { content } of posts()) expect(content.length).toBeLessThanOrEqual(2000);
  // The PM's channel has nothing to do with it.
  expect(world.store.recentMessages(world.company.id, 50).filter(({ from }) => from === "user")).toEqual([]);
});

test("what looks like a password isn't passed on, and neither is anything while it's paused", async () => {
  await write("my password is hunter2hunter");
  expect(heard).toEqual([]);
  expect(last()).toMatchObject({ as: "bot", content: expect.stringContaining("looked like a password") });
  expect(desk.rows().at(-1)).toMatchObject({ tool: "discord", decision: "refused" });
  expect(JSON.stringify(world.store.events(BASEMENT, 0, 1000))).not.toContain("hunter2");
  desk.acting.setMode({ paused: true }, "basement");
  await write("Hello?");
  expect(heard).toEqual([]);
  expect(last().content).toContain("paused");
  desk.acting.setMode({ paused: false }, "basement");
  basement.tech.say = () => {
    throw new Error("That's too long.");
  };
  await write("Hello again");
  expect(last().content).toBe("That's too long.");
});

test("tells secrets from ordinary words", () => {
  const secrets = [
    "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123", "here: ghp_abcdefghijklmnopqrstuvwxyz0123456789", "AKIAABCDEFGHIJKLMNOP", "xoxb-1234567890-abcdefghij",
    "-----BEGIN RSA PRIVATE KEY-----", "sudo password: letmein99", "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMjM0NTY3ODkw.abcdefghijk", "Zk3$9qLm2Xv8Rt5Yp1Nw7Bc4Hd6Js0Fa",
  ];
  for (const text of secrets) expect([text, looksSecret(text)]).toEqual([text, true]);
  const fine = [
    "how much disk space is free?", "commit 3f786850e387550fdab836ed7e6dc881de23001b broke it", "550e8400-e29b-41d4-a716-446655440000",
    "/Users/jacob/Library/Caches/com.apple.Safari/WebKitCache", "please quit Spotify and check the password manager is not running", "the new password prompt looks odd", "",
    "https://example.com/some/very/long/path/with/segments-123",
  ];
  for (const text of fine) expect([text, looksSecret(text)]).toEqual([text, false]);
  expect(withoutTokens("It says AKIAABCDEFGHIJKLMNOP, and your password is asked for")).toBe("It says [left out], and your password is asked for");
});

// ---- Work orders

test("a work order can be approved from its card, which then says how it went", async () => {
  await waiting(quit(SPOTIFY));
  const card = last();
  expect(card).toMatchObject({ as: "Ozzie", content: expect.stringContaining("com.spotify.client") });
  expect(card.content).toContain("It hasn't been used.");
  expect(card.content).toMatch(/Safe, can be undone\. Expires <t:\d+:R>/);
  expect(labels(card)).toEqual(["Approve", "Deny", "Always allow…"]);
  const old = card.buttons;
  await click("Approve", card, "666");
  expect(discord.replies.at(-1)!.content).toContain("Only the owner");
  expect(running()).toContain(501);

  await click("Approve");
  expect(running()).not.toContain(501);
  expect(last().id).toBe(card.id);
  expect(last().content).toContain("Done. Approved on Discord.");
  expect(last().buttons).toEqual([]);
  // The button that is still on the owner's screen.
  await bot.pressed(press, OWNER, card.id, idOf(old, "Deny"));
  expect(discord.replies.at(-1)!.content).toContain("Approved on Discord");
  expect(posts()).toHaveLength(1);
});

test("always allow asks once more, and makes a rule for a week", async () => {
  await waiting(quit(SPOTIFY));
  await click("Always allow…");
  expect(discord.replies.at(-1)!.content).toContain("7 days");
  const { buttons } = discord.replies.at(-1)!;
  expect(running()).toContain(501);
  await bot.pressed(press, OWNER, "another message", idOf(buttons, "Never mind"));
  expect(discord.replies.at(-1)!.content).toContain("Nothing was approved");
  await bot.pressed(press, OWNER, "another message", idOf(buttons, "Make the rule and approve"));
  await bot.idle();
  expect(discord.whispers).toEqual(["Approved, and the rule is on for 7 days."]);
  expect(desk.acting.rules.view()).toMatchObject([{ on: true, madeVia: "discord" }]);
  expect(running()).not.toContain(501);
  // For several things at once there is no such button.
  desk.acting.rules.remove(desk.acting.rules.view()[0]!.id);
  const paths = ["a", "b"].map((name) => desk.mac.file(`~/Downloads/${name}`));
  await waiting(paths.map((path) => trash(path)));
  expect(labels(last())).toEqual(["Approve", "Deny"]);
});

test("what is only for the room can only be denied, and a wrong password shows on its card", async () => {
  const order = await waiting(FLUSH);
  expect(labels(last())).toEqual(["Open the basement", "Deny"]);
  expect(last().buttons![0]).toEqual(DOOR.button);
  expect(last().content).toContain("Approve in the basement.");
  // A button that was never there.
  await bot.pressed(press, OWNER, last().id, `basement:approve:${order.id}:${order.rev}`);
  expect(discord.replies.at(-1)!.content).toContain("Approve it in the basement.");
  for (const n of [1, 2]) {
    await expect(desk.password(order.id, order.rev, "wrong")).rejects.toThrow();
    await bot.idle();
    expect(last().content).toContain(`(${n}/3)`);
  }
  expect(posts()).toHaveLength(1);
  await expect(desk.password(order.id, order.rev, "wrong")).rejects.toThrow();
  await bot.idle();
  expect(posts()[0]!.content).toContain("(3/3)");
  expect(last()).toMatchObject({ mention: OWNER, content: expect.stringContaining("Critical") });
  await click("Deny", posts()[0]);
  expect(posts()[0]!.content).toContain("Denied on Discord.");
  expect(desk.acting.order(order.id).state).toBe("denied");
});

test("without an address for all devices, a card says where to go on the Mac", async () => {
  addresses.shared = null;
  await waiting(FLUSH);
  expect(labels(last())).toEqual(["Deny"]);
  expect(last().content).toContain("<http://127.0.0.1:4600/basement/orders>");
  addresses.shared = "https://mac.example.ts.net";
  desk.acting.records.change({ localOnlyLoopback: true });
  await waiting({ action: "btm_dump", params: {} });
  expect(labels(last())).toEqual(["Deny"]);
});

test("a card follows what happens in the room, and older buttons are out of date", async () => {
  const paths = ["a", "b"].map((name) => desk.mac.file(`~/Downloads/${name}`));
  const order = await waiting(paths.map((path) => trash(path)));
  const { id, buttons } = last();
  await desk.acting.answer(order.id, { answer: "approve", items: [order.items[0]!.id], rev: 1 }, { via: "discord" });
  await bot.idle();
  expect(last().content).toContain("1. ✓ Move a to the Trash");
  expect(labels(last())).toEqual(["Approve", "Deny"]);
  await bot.pressed(press, OWNER, id, idOf(buttons, "Approve"));
  expect(discord.replies.at(-1)!.content).toContain("out of date");
  // The right button on another message.
  await bot.pressed(press, OWNER, "7", idOf(last().buttons, "Approve"));
  expect(discord.replies.at(-1)!.content).toContain("out of date");

  await desk.acting.answer(order.id, { answer: "deny", rev: desk.acting.order(order.id).rev }, { via: "basement" });
  await bot.idle();
  expect(last()).toMatchObject({ id, buttons: [], content: expect.stringContaining("in the basement") });

  await waiting(quit(SPOTIFY));
  later(31 * MINUTE);
  (desk.acting as unknown as { expire(): void }).expire();
  await bot.idle();
  expect(last()).toMatchObject({ buttons: [], content: expect.stringContaining("Expired") });
});

test("paused, a card can be denied and not approved", async () => {
  await waiting(quit(SPOTIFY));
  desk.acting.setMode({ paused: true }, "basement");
  await click("Approve");
  expect(discord.whispers.at(-1)).toContain("paused");
  expect(running()).toContain(501);
  await click("Deny");
  expect(last().content).toContain("Denied on Discord.");
});

test("if Discord doesn't take note of a press, nothing is done", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  const order = await waiting(quit(SPOTIFY));
  discord.acknowledge = async () => {
    throw refused(404, 10062);
  };
  await click("Approve");
  expect(desk.acting.order(order.id).state).toBe("pending");
  expect(warn).toHaveBeenCalled();
  warn.mockRestore();
});

test("a card or a channel that the owner removed comes back while something waits", async () => {
  const order = await waiting(trash(...["a", "b"].map((name) => desk.mac.file(`~/Downloads/${name}`))), quit(SPOTIFY));
  const first = last();
  discord.posts = discord.posts.filter((post) => post !== first);
  await desk.acting.answer(order.id, { answer: "approve", items: [order.items[1]!.id], rev: 1 }, { via: "discord" });
  await bot.idle();
  expect(last().id).not.toBe(first.id);
  expect(labels(last())).toEqual(["Approve", "Deny"]);

  const old = channel();
  discord.remove("tech-support");
  await notice("warn", "The disk is filling up");
  expect(channel()).not.toBe(old);
  expect(posts().map(({ content }) => content)).toEqual([expect.stringContaining("Work order"), expect.stringContaining("The disk is filling up")]);
  await click("Deny", posts()[0]);
  expect(desk.acting.order(order.id).state).not.toBe("pending");
});

test("a card says nothing that only looks like Discord's own, and isn't approved unless all of it is shown", () => {
  const item = { id: "i", action: "files_trash" as const, text: "Move **x**\n``` to the Trash", detail: "~/Downloads/```x\n<@1>", tier: "T2" as const, frees: null, localOnly: false, admin: false, result: null, state: "pending" as const, canAlways: true };
  const order: WorkOrder = { id: "wo", title: "Move [x](https://evil.example) <@1>", why: "# Because", tier: "T2", state: "pending", items: [item], localOnly: false, admin: false, undo: "Can be put back", proposedBy: "tech", at: 0, expiresAt: 60_000, answeredBy: null, rev: 1 };
  const { content } = orderCard(order, { door: DOOR, wrong: 0 });
  expect(content.match(/```/g)).toHaveLength(2);
  expect(content).toContain("\\[x\\](https://evil.example) \\<@1\\>");
  expect(content).toContain("\n\\# Because");

  const many: WorkOrder = { ...order, title: "*".repeat(500), why: "_".repeat(1000), undo: "~".repeat(400), items: Array.from({ length: 25 }, (_, i) => ({ ...item, id: String(i), detail: "x".repeat(200) })) };
  const card = orderCard(many, { door: DOOR, wrong: 2 });
  expect(card.content.length).toBeLessThanOrEqual(2000);
  expect(card.content).toContain("more in the basement");
  expect(labels(card)).toEqual(["Open the basement", "Deny"]);
  expect(onlyInRoom({ ...many, tier: "T1" })).toBeNull();
  expect(orderCard({ ...many, items: [{ ...item, detail: "x".repeat(5000) }] }, { door: DOOR, wrong: 0 }).content.length).toBeLessThanOrEqual(2000);
});

// ---- Notices

test("warnings are told, critical ones mention the owner, and the same one isn't told twice", async () => {
  await notice("info", "Nothing much");
  await notice("warn", "It's *warm*");
  await notice("warn", "It's *warm*");
  await notice("crit", "It's hot");
  expect(posts()).toMatchObject([{ content: "**Warning:** It's \\*warm\\*", as: "Ozzie" }, { content: `<@${OWNER}> **Critical:** It's hot`, mention: OWNER }]);
  expect(posts()[0]!.mention).toBeUndefined();
});

test("at night only critical ones get through, and the rest is summed up in the morning", async () => {
  desk.mac.state.now = new Date(2026, 11, 24, 23, 30).getTime();
  await notice("warn", "Swap is growing");
  await notice("warn", "Swap is growing");
  await notice("warn", "The Mac is warm");
  await notice("crit", "The disk is full");
  expect(posts().map(({ content }) => content)).toEqual([expect.stringContaining("The disk is full")]);
  desk.mac.state.now = new Date(2026, 11, 25, 8, 1).getTime();
  // As after a start: what was held back is stored.
  await bot.stop();
  connect();
  await bot.idle();
  expect(posts()).toHaveLength(2);
  expect(last().content).toMatch(/^\*\*While I was quiet\*\*\n- Swap is growing \(2 times\) <t:\d+:R>\n- The Mac is warm/);
  bot.ready();
  await bot.idle();
  expect(posts()).toHaveLength(2);
});

test("no more than so many an hour, and the others are summed up", async () => {
  desk.acting.records.change({ maxNoticesPerHour: 2 });
  for (const n of [1, 2, 3, 4]) await notice("warn", `Number ${n}`);
  await notice("crit", "This one matters");
  expect(posts().map(({ content }) => content)).toEqual(["**Warning:** Number 1", "**Warning:** Number 2", expect.stringContaining("enough notices"), expect.stringContaining("This one matters")]);
  later(HOUR + MINUTE);
  bot.ready();
  await bot.idle();
  expect(last().content).toContain("- Number 3");
  expect(last().content).toContain("- Number 4");
  // With none allowed, warnings aren't kept for later.
  desk.acting.records.change({ maxNoticesPerHour: 0 });
  await notice("warn", "Unwanted");
  desk.acting.records.change({ maxNoticesPerHour: 5 });
  later(2 * HOUR);
  bot.ready();
  await bot.idle();
  expect(last().content).not.toContain("Unwanted");
});

test("quiet hours go past midnight", () => {
  const at = (h: number, m = 0) => new Date(2026, 0, 5, h, m);
  expect([22, 23, 0, 7, 8].map((h) => isQuiet("23:00-08:00", at(h)))).toEqual([false, true, true, true, false]);
  expect([12, 13, 14].map((h) => isQuiet("12:30-13:30", at(h)))).toEqual([false, true, false]);
  expect(["", "08:00-08:00"].map((hours) => isQuiet(hours, at(8)))).toEqual([false, false]);
});

// ---- Commands

test("status, top and storage say how the Mac is", async () => {
  await waiting(quit(SPOTIFY));
  expect((await command("status")).content).toMatch(/Assist · Ozzie: [\s\S]*CPU \d+%[\s\S]*Quit [\s\S]*expires <t:/);
  expect((await command("top", "memory")).content).toStartWith("```\n");
  const names = (by: string) => top(sample(desk.mac.state.now, []), by).split("\n").slice(2, -1);
  expect(names("cpu")).not.toEqual(names("memory"));
  expect((await command("storage")).content).toContain("free of");
  expect(storage(sample(desk.mac.state.now, []))).toContain("**Could be freed**, about");
  expect(storage({ volumes: [], reclaimable: [] })).toContain("haven't been looked at");
  for (const { content, open } of discord.replies) expect([content.length <= 2000, Boolean(open)]).toEqual([true, false]);
  const before = discord.replies.length;
  expect((await command("status", undefined, "666")).content).toContain("Only the owner");
  expect(discord.replies).toHaveLength(before + 1);
});

test("stop, new, pause, resume and mode", async () => {
  await command("stop");
  expect(stopped).toBe(1);
  const seq = world.store.lastSeq();
  await command("new");
  expect(world.store.events(BASEMENT, seq, 10).map(({ body }) => body.type)).toEqual(["basement.newConversation"]);

  const { records } = desk.acting;
  expect((await command("resume")).content).toContain("isn't paused");
  expect(await command("pause")).toMatchObject({ open: true, content: expect.stringContaining("Paused") });
  expect(records.paused()).toBe(true);
  const { buttons } = await command("resume");
  expect(records.paused()).toBe(true);
  await bot.pressed(press, "666", "m", idOf(buttons, "Resume"));
  expect(records.paused()).toBe(true);
  await bot.pressed(press, OWNER, "m", idOf(buttons, "Stay paused"));
  expect(records.paused()).toBe(true);
  await bot.pressed(press, OWNER, "m", idOf(buttons, "Resume"));
  expect(records.paused()).toBe(false);

  await command("mode", "observe");
  expect(records.mode()).toBe("observe");
  // Discord doesn't offer it, but somebody could send it.
  expect((await command("mode", "autopilot")).content).toContain("in the basement");
  expect(records.mode()).toBe("observe");
  await command("pause", undefined, "666");
  expect(records.paused()).toBe(false);
});

// ---- After a break

test("what was missed is told and read later, once, and what the owner wrote long ago isn't acted on", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  await bot.stop();
  const over = await desk.tech(quit(STEAM));
  await desk.acting.answer(over.waiting[0]!.id, { answer: "deny", rev: 1 }, { via: "basement" });
  await desk.tech(quit(SPOTIFY));
  answers("Here is what I found.");
  desk.acting.records.notice("warn", "It was warm");
  desk.acting.records.notice("crit", "It was hot");
  discord.write(channel(), "Quit everything");
  discord.write(channel(), "my password is hunter2hunter");
  discord.write(channel(), "Not the owner", "666");
  later(40 * MINUTE);
  discord.write(channel(), "How is it now?");
  discord.offline = true;
  connect();
  await bot.idle();
  expect(heard).toEqual([]);
  discord.offline = false;
  await until("it's read", () => heard.length);
  await bot.idle();
  expect(heard).toEqual([["How is it now?", "discord"]]);
  const said = posts().map(({ content }) => content);
  expect(said).toEqual([
    expect.stringContaining("com.spotify.client"),
    "Here is what I found.",
    expect.stringContaining("It was hot"),
    expect.stringContaining("While I was quiet"),
    expect.stringMatching(/Send it again if you still want it:\n- Quit everything\n- something that looked like a password or a token$/),
  ]);

  await bot.stop();
  connect();
  await bot.idle();
  expect(posts()).toHaveLength(said.length);
  expect(heard).toHaveLength(1);
  warn.mockRestore();
});

test("without a basement, the companies are told as always, and commands say it's closed", async () => {
  await bot.stop();
  bot = new Bot({ engine: world.engine, discord, retryMs: 20 });
  bot.ready();
  await bot.idle();
  await notice("crit", "Nobody hears this");
  expect(posts()).toEqual([]);
  expect((await command("status")).content).toContain("closed");
});
