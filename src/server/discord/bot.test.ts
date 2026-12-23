import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { DiscordAPIError } from "@discordjs/rest";
import type { CompanySettings, Idea } from "../../shared/types.ts";
import { newMessage } from "../engine/index.ts";
import { call, ok, until, World } from "../engine/testing.ts";
import { png } from "../png.ts";
import type { Discord, Hook, Interaction, Post, Said } from "./api.ts";
import { Bot } from "./bot.ts";

setDefaultTimeout(40_000);

const OWNER = "1";
const press: Interaction = { id: "i", token: "t" };
const refused = (status: number, code: number) => new DiscordAPIError({ code, message: "No" }, code, status, "POST", "url", { body: undefined, files: undefined });

interface Posted extends Post {
  id: string;
  as: string;
  channel: string;
}

/** A server in memory. */
class Pretend implements Discord {
  next = 100;
  offline = false;
  places: { id: string; name: string; topic?: string; parent?: string; isThread?: boolean; archived?: boolean }[] = [];
  hooks = new Map<string, { name: string; channel: string }>();
  posts: Posted[] = [];
  history: Said[] = [];
  reactions: string[] = [];
  whispers: string[] = [];
  asked: string[] = [];
  private id = () => String(this.next++);
  private reach(place?: string) {
    if (this.offline) throw new Error("fetch failed");
    if (place && !this.places.some(({ id }) => id === place)) throw refused(404, 10003);
  }
  private place(fields: Omit<Pretend["places"][number], "id">) {
    const id = this.id();
    this.places.push({ id, ...fields });
    return id;
  }

  owner = async () => OWNER;
  channels = async () => (this.reach(), this.places.filter(({ isThread }) => !isThread).map(({ id }) => id));
  threads = async () => (this.reach(), this.places.filter(({ isThread, archived }) => isThread && !archived).map(({ id }) => id));
  createCategory = async (name: string) => (this.reach(), this.place({ name }));
  createChannel = async (parent: string, name: string, topic: string) => (this.reach(parent), this.place({ name, topic, parent }));
  renameCategory = async (id: string, name: string) => (this.reach(id), void Object.assign(this.places.find((place) => place.id === id)!, { name }));
  updateChannel = async (id: string, parent: string, name: string, topic: string) => (this.reach(id), this.reach(parent), void Object.assign(this.places.find((place) => place.id === id)!, { name, topic, parent }));
  async createHook(channel: string, name: string) {
    this.reach(channel);
    const id = this.id();
    this.hooks.set(id, { name, channel });
    return { id, token: "secret" };
  }
  updateHook = async (hook: Hook, name: string) => void (this.hooks.get(hook.id)!.name = name);
  async post(hook: Hook, post: Post) {
    const known = this.hooks.get(hook.id);
    this.reach();
    if (!known) throw refused(404, 10015);
    const channel = post.thread ?? known.channel;
    this.reach(channel);
    const id = this.id();
    this.posts.push({ ...post, id, as: known.name, channel });
    return id;
  }
  async removeButtons(_: Hook, message: string, _thread?: string, content?: string) {
    this.reach();
    const post = this.posts.find(({ id }) => id === message)!;
    post.buttons = undefined;
    if (content) post.content = content;
  }
  say = async (channel: string, content: string) => (this.reach(channel), void this.posts.push({ id: this.id(), as: "bot", channel, content }));
  startThread = async (parent: string, _: string, name: string) => (this.reach(parent), this.place({ name, parent, isThread: true }));
  archive = async (thread: string) => void (this.places.find(({ id }) => id === thread)!.archived = true);
  typing = async () => {};
  react = async (_: string, message: string, emoji: string) => void this.reactions.push(`${emoji} ${message}`);
  messagesAfter = async (channel: string, after: string) => (this.reach(channel), this.history.filter((said) => said.channel === channel && Number(said.id) > Number(after)));
  acknowledge = async () => {};
  whisper = async (_: Interaction, content: string) => void this.whispers.push(content);
  ask = async (_: Interaction, id: string) => void this.asked.push(id);

  /** Discord removes a channel's threads and webhooks with it. */
  remove(channel: string) {
    const { id } = this.places.find(({ name }) => name === channel)!;
    this.places = this.places.filter((place) => place.id !== id && !(place.isThread && place.parent === id));
    for (const [hook, { channel }] of this.hooks) if (channel === id) this.hooks.delete(hook);
  }
  write(channel: string, text: string, author = OWNER): Said {
    const said = { id: this.id(), channel, author, text, attachments: [] };
    this.history.push(said);
    return said;
  }
}

let world: World;
let discord: Pretend;
let bot: Bot;
afterEach(async () => {
  await bot.stop();
  await world.destroy();
});
/** Most tests do without Muse and the Coach, and their channels. */
async function create({ muse = false, coach = false } = {}) {
  world = await World.create();
  if (!muse) world.engine.staff(world.company.id, { role: "muse", hired: false });
  if (!coach) world.engine.staff(world.company.id, { role: "coach", hired: false });
  discord = new Pretend();
  connect();
  await bot.idle();
}
function connect() {
  bot = new Bot({ engine: world.engine, discord, retryMs: 20 });
  bot.ready();
}
const channel = (of = "pm") => discord.places.find(({ name }) => name === of)!.id;
const threads = (of: string) => discord.places.filter(({ isThread, parent }) => isThread && parent === channel(of));
const thread = () => until("there is a thread", () => discord.places.find(({ isThread }) => isThread));
const posted = (text: string) => until(`"${text}" was posted`, () => discord.posts.find(({ content }) => content.includes(text)));
/** The categories and channels, as "Category/channel". */
const tree = () => discord.places.map(({ name, parent }) => [discord.places.find(({ id }) => id === parent)?.name, name].filter(Boolean).join("/"));
const pms = () => discord.places.filter(({ name }) => name === "pm").map(({ id }) => id);
const second = async () => {
  await world.engine.createCompany({ name: "Café Two", repoPath: `${world.root}/two`, createRepo: true });
  await until("the new company has a channel", () => pms().length === 2);
  await bot.idle();
};
const write = (place: string, text: string, author?: string) => {
  const said = discord.write(place, text, author);
  bot.said(said);
  return said;
};

test("every company gets a channel, and what the owner writes there is answered by the PM", async () => {
  await create();
  const pm = world.agent("pm").name;
  expect(discord.posts).toHaveLength(2);
  expect(await posted(`I'm ${pm}`)).toMatchObject({ as: pm, channel: channel() });

  write(channel(), "Not for you", "666");
  write(channel(), "Please build it [card]");
  expect(await posted("It's on the board.")).toMatchObject({ as: pm, channel: channel() });
  expect(world.store.cards(world.company.id)).toHaveLength(1);
  expect(world.store.recentMessages(world.company.id, 50).some(({ body }) => body === "Not for you")).toBe(false);

  // What is said on the website is answered there.
  const sent = world.engine.tell(world.company.id, "Hello from the website");
  await until("the PM answered", () => world.store.recentMessages(world.company.id, 50).find(({ replyTo }) => replyTo === sent.id));
  await bot.idle();
  expect(discord.posts.filter(({ content }) => content.includes("simplest version"))).toEqual([]);

  await second();
  expect(tree()).toEqual(["Testers", "Testers/pm", "Testers/design", "Café Two", "Café Two/pm", "Café Two/design", "Café Two/muse", "Café Two/coach"]);
});

test("companies from when all shared a category each get their own, and keep their channel", async () => {
  await create();
  await second();
  const channels = pms();
  await bot.stop();
  // As it was before.
  const { store } = world;
  const shared = discord.places[0]!;
  shared.name = "compAIny";
  discord.places = discord.places.filter(({ name }) => name !== "Café Two");
  store.set("discord:category", shared.id);
  for (const [i, { id, name }] of store.companies().entries()) {
    const place = discord.places.find((place) => place.id === channels[i])!;
    Object.assign(place, { name: name.toLowerCase(), parent: shared.id });
    const { category: _, ...office } = store.get<Record<string, unknown>>(`discord:office:${id}`)!;
    store.set(`discord:office:${id}`, { ...office, name: place.name });
    store.set(`discord:category:${id}`, null);
  }
  const before = discord.posts.length;

  // The line breaks once at each step.
  for (const step of ["renameCategory", "updateChannel"] as const) {
    const real = discord[step] as () => Promise<undefined>;
    discord[step] = async () => {
      discord[step] = real;
      throw new Error("fetch failed");
    };
  }
  connect();
  await until("both have moved", () => pms().length === 2);
  await bot.idle();
  expect(pms()).toEqual(channels);
  expect(tree().sort()).toEqual(["Café Two", "Café Two/coach", "Café Two/design", "Café Two/muse", "Café Two/pm", "Testers", "Testers/design", "Testers/pm"]);
  expect(discord.places.find(({ name }) => name === "Testers")).toBe(shared);
  expect(discord.posts).toHaveLength(before);
  expect(store.get("discord:category")).toBeNull();
});

test("a category is renamed with its company, and made again around the channel when it was removed", async () => {
  await create();
  const [category, pm, design] = discord.places;
  await world.engine.updateCompany(world.company.id, { name: "Kitty" });
  await until("the topic has changed", () => pm!.topic!.includes("Kitty"));
  await bot.idle();
  expect(discord.places).toEqual([{ id: category!.id, name: "Kitty" }, { ...pm!, name: "pm", parent: category!.id }, { ...design!, name: "design", parent: category!.id }]);
  expect(design!.topic).toContain("Kitty");

  // Discord keeps the channels of a category that is removed.
  discord.places = [pm!, design!];
  pm!.parent = design!.parent = undefined;
  bot.ready();
  await bot.idle();
  expect(tree()).toEqual(["Kitty/pm", "Kitty/design", "Kitty"]);
  expect(pms()).toEqual([pm!.id]);
  expect(discord.posts).toHaveLength(2);

  // A name that Discord refuses isn't tried again.
  let tries = 0;
  discord.renameCategory = async () => {
    tries++;
    throw refused(400, 50035);
  };
  await world.engine.updateCompany(world.company.id, { name: "Refused" });
  await until("the topic has changed", () => pm!.topic!.includes("Refused"));
  bot.ready();
  await bot.idle();
  expect(tries).toBe(1);
});

test("a card that needs the owner gets a thread, from the question to the merge", async () => {
  await create();
  const { id } = world.add("Add a thing [ask]");
  const place = (await thread()).id;
  expect(await posted("I have a question about card 1")).toMatchObject({ channel: channel() });
  expect(await posted("Should this work for everyone")).toMatchObject({ channel: place, buttons: undefined });
  const said = write(place, "Only signed-in people");
  await until("the answer was taken", () => discord.reactions.includes(`✅ ${said.id}`));

  const done = await until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.length === 2));
  expect(done).toMatchObject({ channel: place, mention: OWNER });
  expect(done.content).toContain("is ready.");
  expect(discord.places.filter(({ isThread }) => isThread)).toHaveLength(1);

  await bot.pressed(press, "666", done.id, `approve:${id}`);
  expect(discord.whispers.at(-1)).toContain("Only the owner");
  await bot.pressed(press, OWNER, done.id, `changes:${id}`);
  expect(discord.asked).toEqual([`send-changes:${id}`]);
  await bot.submitted(press, OWNER, `send-changes:${id}`, "Make it blue");
  expect(await posted("> Make it blue")).toMatchObject({ channel: place });
  const again = await until("it can be approved again", () => discord.posts.find(({ id, buttons }) => buttons?.length === 2 && id !== done.id));
  expect(done.buttons).toBeUndefined();

  // An old button does nothing.
  await bot.pressed(press, OWNER, done.id, `approve:${id}`);
  expect(discord.whispers.at(-1)).toContain("dealt with");
  expect(world.card(id).column).toBe("approval");

  write(place, "Why blue?");
  expect(await posted("simplest version")).toMatchObject({ channel: place });

  await bot.pressed(press, OWNER, again.id, `approve:${id}`);
  expect(await posted("Merged into main.")).toMatchObject({ channel: place });
  await until("the thread is put away", () => discord.places.find(({ id }) => id === place)!.archived);
  expect(world.card(id).column).toBe("done");
});

test("a card that failed can be tried again, and one that merges by itself is announced", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { autoMerge: true } });
  world.script = (request) => (request.tools.some(({ name }) => name === "submit_work") ? Promise.resolve(ok()) : undefined);
  const { id } = world.add("Add a thing");
  await world.needs(id, "failed");
  const failed = await until("it can be tried again", () => discord.posts.find(({ buttons }) => buttons?.[0]?.label === "Try again"));
  await bot.pressed(press, OWNER, failed.id, `retry:${id}`);
  expect(discord.whispers).toEqual([]);
  await world.engine.cancel(id);
  await posted("cancelled");

  world.script = () => undefined;
  world.add("Second");
  expect(await posted("is finished and merged into main")).toMatchObject({ channel: channel() });
});

test("a card that goes live after approval says so, and a failed deploy can be tried again", async () => {
  await create();
  const flag = `${world.root}/ready`;
  await world.engine.updateCompany(world.company.id, { settings: { deployCommand: `test -e '${flag}' || { echo No oven.; exit 1; }` } });
  const { id } = world.add("Add a thing");
  const ready = await until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.[0]?.label === "Approve and deploy"));
  const place = ready.channel;
  await bot.pressed(press, OWNER, ready.id, `approve:${id}`);
  const failed = await until("it can be tried again", () => discord.posts.find(({ buttons }) => buttons?.[0]?.label === "Try again"));
  expect(failed.content).toContain("No oven.");
  await Bun.write(flag, "");
  await bot.pressed(press, OWNER, failed.id, `retry:${id}`);
  expect(await posted("It's live.")).toMatchObject({ channel: place });
  await bot.idle();
  expect(discord.posts.filter(({ content }) => content.includes("going live now"))).toHaveLength(1);
});

test("what happened while the line was down is told later, once, and missed messages are read", async () => {
  await create();
  discord.offline = true;
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  discord.write(channel(), "Are you there?");
  discord.offline = false;
  await posted("waits for your approval");
  await posted("simplest version");
  await bot.idle();

  const before = discord.posts.length;
  await bot.stop();
  await world.restart();
  discord.write(channel(), "And now? [card]");
  connect();
  await posted("It's on the board.");
  await bot.idle();
  expect(discord.posts).toHaveLength(before + 1);
});

test("that a card is finished is told later too, and its buttons go away then", async () => {
  await create();
  const { id } = await still();
  finish(id);
  const done = await waitsForApproval();
  await bot.idle();
  discord.offline = true;
  world.store.updateCard(id, { column: "done", needsYou: null });
  await bot.idle();
  expect(done.buttons).toHaveLength(2);
  discord.offline = false;
  await until("the thread is put away", () => threads("pm")[0]!.archived);
  expect(done.buttons).toBeUndefined();
  expect(saying("Merged into main.")).toMatchObject([{ channel: done.channel }]);
});

test("what the owner removes on Discord is made again when it's needed", async () => {
  await create();
  const { id } = world.add("Add a thing [ask]");
  const first = await thread();
  await posted("Should this work for everyone");
  await bot.idle();
  discord.hooks.clear();
  discord.places = discord.places.filter((place) => place !== first);
  world.engine.sendMessage(id, { to: world.agent("pm").id, body: "Everyone", replyTo: world.card(id).needsYou!.messageId! });
  const done = await until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.length === 2));
  expect(done.channel).toBe((await thread()).id);
  await bot.idle();

  discord.places = [];
  discord.hooks.clear();
  await world.engine.approve(id);
  await until("there is a new channel", () => discord.places.some(({ name }) => name === "pm"));
});

test("the PM who can't answer now is excused", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0 } });
  write(channel(), "Hello?");
  expect(await posted("is used up")).toMatchObject({ as: "bot", channel: channel() });
  world.add("One");
  expect((await until("the PM says so", () => discord.posts.find(({ as, content }) => as !== "bot" && content.includes("budget")))).channel).toBe(channel());
  expect(discord.places.some(({ isThread }) => isThread)).toBe(false);
});

test("each reason why the company waits is told once a day", async () => {
  await create();
  const told = (text: string) => discord.posts.filter(({ as, content }) => as !== "bot" && content.includes(text)).length;
  const settings = (changes: Partial<CompanySettings>) => world.engine.updateCompany(world.company.id, { settings: changes });
  await settings({ dailyBudgetUsd: 0 });
  world.add("One");
  await until("the budget is told", () => told("budget") === 1);
  await settings({ dailyBudgetUsd: 50, readPaths: [join(world.root, "not-there")] });
  await until("the folder is told too", () => told("not-there is missing") === 1);
  await settings({ dailyBudgetUsd: 0 });
  await until("the card says it's the budget again", () => world.store.cards(world.company.id)[0]!.needsYou!.text.includes("budget"));
  await settings({ dailyBudgetUsd: 50 });
  await until("and the folder", () => world.store.cards(world.company.id)[0]!.needsYou!.text.includes("not-there"));
  await Bun.sleep(100);
  expect([told("budget"), told("not-there is missing")]).toEqual([1, 1]);
});

// ---- Everybody's own channel --------------------------------------------------------

/** Somebody asks the owner about a card, as if their turn had. Returns the question's id. */
function ask(cardId: string, role: "architect" | "qa" | "uiux", body: string): string {
  const { id } = world.agent(role);
  const question = newMessage({ companyId: world.company.id, cardId, from: id, to: "user", kind: "question", body });
  world.store.tx(() => {
    world.store.putMessage(question);
    world.engine.enqueue({ kind: "answer", agentId: id, cardId, state: "waiting", waitingOn: question.id });
    world.engine.refreshNeedsYou(cardId);
  });
  return question.id;
}
/** A card on which nobody works, so that only the test decides what it needs. */
async function still(title = "Add a thing") {
  await world.engine.updateCompany(world.company.id, { paused: true });
  const card = world.add(title);
  for (const job of world.store.cardJobs(card.id)) world.store.updateJob(job.id, { state: "done" });
  return card;
}
const finish = (id: string) => {
  world.store.updateCard(id, { column: "approval", report: "It works." });
  world.engine.refreshNeedsYou(id);
};
const waitsForApproval = () => until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.length === 2));
const mockup = () => until("the mock-up is there", () => discord.posts.find(({ buttons }) => buttons?.[0]?.label === "Looks good"));
const saying = (text: string) => discord.posts.filter(({ content }) => content.includes(text));

test("a mock-up is in the UI/UX Engineer's channel and the approval in the PM's, until the card is done", async () => {
  await create();
  const uiux = world.agent("uiux").name;
  const pm = world.agent("pm").name;
  expect(await posted(`I'm ${uiux}, UI/UX Engineer at Testers`)).toMatchObject({ as: uiux, channel: channel("design") });
  const { id } = world.add("Add a page [mockup]");
  const shown = await mockup();
  expect(threads("design").map(({ id }) => id)).toEqual([shown.channel]);
  expect(threads("pm")).toEqual([]);
  await bot.pressed(press, OWNER, shown.id, `looks-good:${id}`);

  const done = await waitsForApproval();
  expect(discord.whispers).toEqual([]);
  expect(shown.buttons).toBeUndefined();
  expect(threads("pm").map(({ id }) => id)).toEqual([done.channel]);
  await bot.pressed(press, OWNER, done.id, `changes:${id}`);
  await bot.submitted(press, OWNER, `send-changes:${id}`, "Make it blue");
  expect(await posted("> Make it blue")).toMatchObject({ channel: done.channel });
  const again = await until("it can be approved again", () => discord.posts.find(({ id, buttons }) => buttons?.length === 2 && id !== done.id));
  await bot.pressed(press, OWNER, again.id, `approve:${id}`);
  await until("both threads are put away", () => [...threads("pm"), ...threads("design")].every(({ archived }) => archived));
  await bot.idle();
  expect(saying("Merged into main.")).toMatchObject([{ as: pm, channel: done.channel }]);
  expect(saying("is finished and merged")).toEqual([]);
  // Nobody posts in somebody else's channel.
  const places = [channel("design"), shown.channel];
  for (const { as, channel } of discord.posts.filter(({ as }) => as !== "bot")) expect(places.includes(channel)).toBe(as === uiux);
});

test("a card that merges by itself is announced by the PM, also when somebody else had a question about it", async () => {
  await create();
  const { id } = await still();
  ask(id, "uiux", "Round or square?");
  await posted("Round or square?");
  world.store.tx(() => {
    for (const job of world.store.cardJobs(id)) world.store.updateJob(job.id, { state: "done" });
    world.store.updateCard(id, { column: "done", needsYou: null });
  });
  expect(await posted("is finished and merged into main")).toMatchObject({ as: world.agent("pm").name, channel: channel() });
  await bot.idle();
  expect(threads("design")).toMatchObject([{ archived: true }]);
  expect(discord.posts.at(-1)!.content).toContain("is finished and merged");
});

test("the others get a channel with their first question, and answers and buttons stay apart", async () => {
  await create();
  const { id } = await still();
  expect(tree()).toEqual(["Testers", "Testers/pm", "Testers/design"]);
  const question = ask(id, "architect", "One table or two?");
  const { name } = world.agent("architect");
  const { channel: place } = await posted("One table or two?");
  expect(await posted(`I'm ${name}, Architect at Testers`)).toMatchObject({ as: name, channel: channel("architect") });
  expect(threads("architect").map(({ id }) => id)).toEqual([place]);
  expect(discord.places.some(({ name }) => name === "qa")).toBe(false);

  const said = write(place, "Two");
  await until("the answer was taken", () => discord.reactions.includes(`✅ ${said.id}`));
  expect(world.store.message(question)!.answeredAt).not.toBeNull();

  for (const job of world.store.cardJobs(id)) world.store.updateJob(job.id, { state: "done" });
  finish(id);
  const done = await waitsForApproval();
  expect(threads("pm").map(({ id }) => id)).toEqual([done.channel]);
  // Another question takes the place of the approval, and the buttons go away in the other thread.
  ask(id, "qa", "Which browser?");
  expect(await posted("Which browser?")).toMatchObject({ channel: threads("qa")[0]!.id });
  expect(done.buttons).toBeUndefined();
  await bot.pressed(press, OWNER, done.id, `approve:${id}`);
  expect(discord.whispers.at(-1)).toContain("dealt with");

  await world.engine.cancel(id);
  await until("all are put away", () => discord.places.every(({ isThread, archived }) => !isThread || archived));
  expect(saying("This card was cancelled.").map(({ as, channel }) => [as, channel]).sort()).toEqual(
    (["pm", "architect", "qa"] as const).map((role) => [world.agent(role).name, threads(role)[0]!.id]).sort(),
  );
});

test("who isn't waiting for an answer says where to write instead, also after a reconnect and when they have gone", async () => {
  await create();
  const { id } = await still();
  const question = ask(id, "uiux", "Round or square?");
  const { channel: place } = await posted("Round or square?");
  world.engine.sendMessage(id, { to: world.agent("uiux").id, body: "Round", replyTo: question });
  await bot.idle();
  const { name } = world.agent("uiux");
  const there = `To talk, write to ${world.agent("pm").name} in <#${channel()}>.`;
  const told = () => discord.posts.filter(({ as }) => as === "bot").map(({ channel, content }) => [channel, content]);
  const inThread = [place, `${name} isn't waiting for an answer here. ${there}`];
  const inChannel = [channel("design"), `${name} only reads answers in the threads of cards. ${there}`];
  expect(discord.places.find(({ name }) => name === "design")!.topic).toContain(there);
  expect((await posted(`I'm ${name}`)).content).toContain(there);

  write(place, "And blue");
  write(channel("design"), "Hello?");
  await bot.idle();
  expect(told()).toEqual([inThread, inChannel]);

  world.engine.staff(world.company.id, { role: "uiux", hired: false });
  await bot.stop();
  discord.write(place, "Still there?");
  discord.write(channel("design"), "Anybody?");
  connect();
  await bot.idle();
  expect(told()).toEqual([inThread, inChannel, inChannel, inThread]);
  expect(world.store.recentMessages(world.company.id, 50).filter(({ from }) => from === "user")).toHaveLength(1);

  // What somebody else asks can only be answered in their thread. The PM listens in theirs anyway.
  finish(id);
  const done = await waitsForApproval();
  const open = ask(id, "architect", "One table or two?");
  await posted("One table or two?");
  write(place, "Two");
  write(done.channel, "Three");
  await bot.idle();
  expect(told().at(-1)).toEqual(inThread);
  expect(world.store.message(open)!.answeredAt).toBeNull();
  expect(world.store.cardMessages(id).at(-1)).toMatchObject({ to: world.agent("pm").id, body: "Three", replyTo: null });
});

test("a question is asked again when its channel was removed, even if the line breaks meanwhile", async () => {
  await create();
  const { id } = await still();
  ask(id, "architect", "One table or two?");
  await posted("One table or two?");
  await bot.idle();
  discord.remove("architect");
  const { createHook } = discord;
  discord.createHook = async () => {
    discord.createHook = createHook;
    throw new Error("fetch failed");
  };
  bot.ready();
  await until("it's there again", () => saying("One table or two?").length === 2);
  await bot.idle();
  expect(discord.places.filter(({ name }) => name === "architect")).toHaveLength(1);
  const said = write(threads("architect")[0]!.id, "Two");
  await until("the answer was taken", () => discord.reactions.includes(`✅ ${said.id}`));

  // Without an open question, nobody needs it.
  discord.remove("architect");
  bot.ready();
  await bot.idle();
  expect(tree()).toEqual(["Testers", "Testers/pm", "Testers/design"]);
});

test("a thread that was removed takes no other thread with it", async () => {
  await create();
  const { id } = await still();
  finish(id);
  const { channel: place } = await waitsForApproval();
  const question = ask(id, "uiux", "Round or square?");
  const first = (await posted("Round or square?")).channel;
  await bot.idle();
  discord.places = discord.places.filter(({ id }) => id !== first);
  world.engine.sendMessage(id, { to: world.agent("uiux").id, body: "Round", replyTo: question });
  for (const job of world.store.cardJobs(id)) world.store.updateJob(job.id, { state: "done" });
  ask(id, "uiux", "Red or blue?");
  expect(await posted("Red or blue?")).toMatchObject({ channel: threads("design")[0]!.id });
  await world.engine.cancel(id);
  await until("both are put away", () => [...threads("pm"), ...threads("design")].every(({ archived }) => archived));
  expect(saying("This card was cancelled.").map(({ channel }) => channel)).toEqual([place, threads("design")[0]!.id]);
});

/** Puts everything back to how it was stored when the whole team posted in the PM's channel. */
function asBefore(cardId: string) {
  const { store, company } = world;
  const office = store.get<{ channel: string; hooks: Record<string, unknown> }>(`discord:office:${company.id}`)!;
  for (const role of ["uiux", "coach"] as const) {
    const room = store.get<typeof office>(`discord:room:${company.id}:${role}`);
    if (!room) continue;
    for (const hook of discord.hooks.values()) if (hook.channel === room.channel) hook.channel = office.channel;
    for (const place of discord.places) if (place.parent === room.channel) place.parent = office.channel;
    for (const post of discord.posts) if (post.channel === room.channel) post.channel = office.channel;
    Object.assign(office.hooks, room.hooks);
    discord.places = discord.places.filter(({ id }) => id !== room.channel);
    store.set(`discord:room:${company.id}:${role}`, null);
  }
  store.set(`discord:office:${company.id}`, office);
  store.set(`discord:thread:${cardId}`, { ...store.get<object>(`discord:thread:${cardId}:uiux`)!, channel: office.channel });
  store.set(`discord:thread:${cardId}:uiux`, null);
  for (const { id } of store.ideas(company.id)) store.set(`discord:idea:${id}`, { ...store.get<object>(`discord:idea:${id}`)!, channel: office.channel });
}

test("what was in the PM's channel before everybody had their own still works there", async () => {
  await create({ coach: true });
  const { id } = world.add("Add a page [mockup]");
  const first = await mockup();
  suggest("A check", 1);
  const idea = await posted("It repeats.");
  await bot.idle();
  await bot.stop();
  asBefore(id);
  expect(tree()).toEqual(["Testers", "Testers/pm", "pm/1 · Add a page [mockup]"]);
  const before = discord.posts.length;

  connect();
  await bot.idle();
  // Only the two who have a channel now say hello.
  expect(discord.posts.slice(before).map(({ content }) => content.slice(0, 4))).toEqual(["Hi! ", "Hi! "]);
  expect(first.buttons).toHaveLength(1);

  // An answer is taken in the old thread, and the next mock-up is in the new channel.
  const said = write(first.channel, "Make it blue");
  const next = await until("there is another", () => discord.posts.find(({ id, buttons }) => id !== first.id && buttons?.[0]?.label === "Looks good"));
  expect(discord.reactions).toContain(`✅ ${said.id}`);
  expect(first.buttons).toBeUndefined();
  expect(next.channel).toBe(threads("design")[0]!.id);
  await bot.pressed(press, OWNER, next.id, `looks-good:${id}`);
  // The old thread is the PM's now.
  expect(await posted("is ready.")).toMatchObject({ as: world.agent("pm").name, channel: first.channel, buttons: { length: 2 } });

  await bot.pressed(press, OWNER, idea.id, "make-card:A check");
  await until("the post says so", () => idea.content.endsWith("-# On the board as card 2."));
  expect(ideaPosts()).toHaveLength(1);
});

test("the old button of a mock-up in the PM's channel still works", async () => {
  await create();
  const { id } = world.add("Add a page [mockup]");
  const first = await mockup();
  await bot.idle();
  await bot.stop();
  asBefore(id);
  connect();
  await bot.idle();
  await bot.pressed(press, OWNER, first.id, `looks-good:${id}`);
  expect(discord.whispers).toEqual([]);
  expect(await waitsForApproval()).toMatchObject({ channel: first.channel, mention: OWNER });
  expect(first.buttons).toBeUndefined();
  expect(threads("design")).toEqual([]);
});

// ---- Pictures ------------------------------------------------------------------

const captions = (post: Post) => post.pictures?.map(({ caption }) => caption);

test("a mock-up is shown with its pictures and a button that says it looks good, and the finished work with its own", async () => {
  await create();
  const { id } = world.add("Add a page [mockup]");
  const first = await until("the mock-up is there", () => discord.posts.find(({ buttons }) => buttons?.[0]?.label === "Looks good"));
  expect(first).toMatchObject({ as: world.agent("uiux").name, channel: (await thread()).id });
  expect(captions(first)).toEqual(["The page on a phone", "The page on a desktop"]);
  expect(first.pictures![0]!.bytes.length).toBeGreaterThan(100);

  // Pressing the old button can't agree to a mock-up that hasn't been posted yet.
  write(first.channel, "Make it blue");
  const second = await until("there is another", () => discord.posts.find(({ id, buttons }) => id !== first.id && buttons?.[0]?.label === "Looks good"));
  expect(first.buttons).toBeUndefined();
  await bot.pressed(press, OWNER, first.id, `looks-good:${id}`);
  expect(discord.whispers.at(-1)).toContain("dealt with");
  const { needsYou } = world.card(id);
  world.store.updateCard(id, { needsYou: { ...needsYou!, messageId: "newer" } });
  await bot.pressed(press, OWNER, second.id, `looks-good:${id}`);
  expect(discord.whispers).toHaveLength(2);
  world.store.updateCard(id, { needsYou });
  await bot.idle();

  const button = discord.posts.findLast(({ buttons }) => buttons?.[0]?.label === "Looks good")!;
  await bot.pressed(press, OWNER, button.id, `looks-good:${id}`);
  expect(discord.whispers).toHaveLength(2);
  expect(world.store.cardMessages(id).find(({ replyTo }) => replyTo === needsYou!.messageId)!.body).toBe("Looks good.");

  const done = await until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.length === 2));
  expect(captions(done)).toEqual(["The page on a phone", "The page on a desktop"]);
  expect(discord.posts.filter(({ content }) => content.includes("is ready."))).toHaveLength(1);
});

test("the text comes through when pictures are missing or refused, and a lost connection tells it once", async () => {
  await create();
  const post = discord.post.bind(discord);
  let refusals = 0;
  discord.post = async (hook, what) => {
    if (what.pictures?.length) {
      refusals++;
      throw refused(413, 40005);
    }
    return post(hook, what);
  };
  const { id } = world.add("Add a page [mockup]");
  const question = await until("the mock-up is there", () => discord.posts.find(({ buttons }) => buttons?.[0]?.label === "Looks good"));
  expect([refusals, question.pictures]).toEqual([1, []]);
  expect(question.content).toContain("The pictures are on the website.");

  discord.post = post;
  discord.offline = true;
  await bot.pressed(press, OWNER, question.id, `looks-good:${id}`);
  await world.needs(id, "approval");
  const picture = world.store.tasks(id).at(-1)!.pictures![0]!;
  await rm(join(world.home, "pictures", `${picture.id}.png`));
  discord.offline = false;
  const done = await until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.length === 2));
  expect(captions(done)).toEqual(["The page on a desktop"]);
  await bot.idle();
  expect(discord.posts.filter(({ content }) => content.includes("is ready."))).toHaveLength(1);
});

test("more pictures than fit in one message are spread, with the buttons last", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { paused: true });
  const { id } = world.add("Add a page");
  const bytes = png({ width: 1, height: 1, pixels: new Uint8Array(4) }, 1);
  const pictures = await Promise.all(
    Array.from({ length: 12 }, async (_, i) => {
      const picture = { id: crypto.randomUUID(), caption: `${i + 1}`, width: 1, height: 1 };
      await Bun.write(join(world.home, "pictures", `${picture.id}.png`), bytes);
      return picture;
    }),
  );
  const task = world.engine.addServerTask(id, { title: "T", description: "D", acceptance: [] });
  world.store.updateTask(task.id, { pictures });
  world.store.updateCard(id, { column: "approval", report: "It works." });
  world.engine.refreshNeedsYou(id);
  const done = await until("it can be approved", () => discord.posts.find(({ buttons }) => buttons?.length === 2));
  const posts = discord.posts.filter(({ pictures }) => pictures?.length);
  expect(posts.map((post) => post.pictures!.length)).toEqual([10, 2]);
  expect(posts.at(-1)).toBe(done);
  expect(done.content).toContain("It works.");
});

// ---- Muse ----------------------------------------------------------------------

const museChannel = () => until("Muse has a channel", () => discord.places.find(({ name }) => name === "muse")?.id);
const staff = (hired: boolean) => world.engine.staff(world.company.id, { role: "muse", hired });
/** Muse's turn for today. */
const inspire = () => {
  world.now = new Date(world.now).setHours(9);
  world.engine.poke();
  return until("there are ideas", () => world.store.ideas(world.company.id).length === 2 && world.store.ideas(world.company.id));
};
const ideaPosts = () => discord.posts.filter(({ content }) => content.startsWith("**Idea"));

test("Muse gets a channel when they are hired, answers there, and it stays when they go", async () => {
  await create();
  expect(tree()).toEqual(["Testers", "Testers/pm", "Testers/design"]);
  const { name } = staff(true);
  const place = await museChannel();
  expect(await posted(`I'm ${name}, the Muse`)).toMatchObject({ as: name, channel: place });
  expect(tree()).toEqual(["Testers", "Testers/pm", "Testers/design", "Testers/muse"]);

  // Each of them answers in their own channel, also when both are asked at once.
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  world.script = (request) => (request.role === "pm" ? hold.then(() => ({ ...ok(), finalText: "From the PM" })) : undefined);
  write(channel(), "How is it going?");
  write(place, "What else? [ideas]");
  expect(await posted("a little music")).toMatchObject({ as: name, channel: place, thread: undefined });
  expect(ideaPosts()).toMatchObject([{ as: name, channel: place, buttons: { length: 2 } }]);
  release();
  expect(await posted("From the PM")).toMatchObject({ as: world.agent("pm").name, channel: channel() });

  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0 } });
  write(place, "Hello?");
  expect((await posted("is used up")).content).toContain(`${name} will answer`);
  staff(false);
  expect(await posted("couldn't answer")).toMatchObject({ as: "bot", channel: place });
  expect(world.store.keys("discord:waiting:")).toEqual([]);
  const before = discord.posts.length;
  write(place, "Anybody?");
  expect(await posted("Nobody has the job of Muse")).toMatchObject({ channel: place });
  staff(true);
  await bot.idle();
  expect(discord.posts).toHaveLength(before + 1);
  expect(await museChannel()).toBe(place);
});

test("ideas have buttons until they are decided, here or elsewhere", async () => {
  await create({ muse: true });
  const [first, second] = await inspire();
  await world.engine.updateCompany(world.company.id, { paused: true });
  const [one, two] = await until("both are posted", () => ideaPosts().length === 2 && ideaPosts());
  expect(one).toMatchObject({ channel: await museChannel(), buttons: [{ label: "Make it a card" }, { label: "Pass" }] });
  expect(one!.mention).toBeUndefined();
  expect(one!.content).toStartWith("**Idea 1: A postcard from yesterday**\n\nThe nicest thing from the day before greets you when you come back.\n\nA small card");

  await bot.pressed(press, "666", one!.id, `make-card:${first!.id}`);
  expect(discord.whispers.at(-1)).toContain("Only the owner");
  await bot.pressed(press, OWNER, one!.id, `make-card:${first!.id}`);
  await until("it says so", () => one!.content.endsWith("\n\n-# On the board as card 1."));
  expect(one!.buttons).toBeUndefined();

  await bot.pressed(press, OWNER, two!.id, `pass:${second!.id}`);
  expect(discord.asked).toEqual([`send-pass:${second!.id}`]);
  await bot.submitted(press, OWNER, `send-pass:${second!.id}`, "");
  await until("it says so", () => two!.content.endsWith("\n\n-# Passed."));
  expect(world.store.idea(second!.id)).toMatchObject({ status: "passed", reason: null });

  // Old buttons, and a window that was still open.
  for (const button of [`make-card:${second!.id}`, `pass:${second!.id}`, `make-card:${first!.id}`]) {
    discord.whispers = [];
    await bot.pressed(press, OWNER, two!.id, button);
    expect(discord.whispers).toEqual(["This has been dealt with already."]);
  }
  await bot.submitted(press, OWNER, `send-pass:${second!.id}`, "Late");
  expect(discord.whispers.at(-1)).toContain("already");

  world.engine.makeCard(second!.id);
  await until("the post has the news", () => two!.content.endsWith("-# On the board as card 2."));
  expect(two!.content).not.toContain("Passed.");
  expect(ideaPosts()).toHaveLength(2);
});

test("ideas and decisions from while the line was down are told later, once, and so are those in a new channel", async () => {
  await create({ muse: true });
  const place = await museChannel();
  discord.offline = true;
  const [first, second] = await inspire();
  discord.write(place, "Are you there?");
  discord.offline = false;
  await posted("a little music");
  const [one, two] = await until("both are posted", () => ideaPosts().length === 2 && ideaPosts());
  discord.offline = true;
  world.engine.passOnIdea(first!.id, "No");
  await Bun.sleep(50);
  expect(one!.buttons).toHaveLength(2);
  discord.offline = false;
  await until("it says so", () => one!.content.endsWith("-# Passed."));
  await bot.stop();
  await world.restart();
  connect();
  await bot.idle();
  expect(ideaPosts()).toHaveLength(2);

  // Without the old channel, what is still open moves to the new one.
  discord.places = discord.places.filter(({ id }) => id !== place);
  discord.hooks.clear();
  bot.ready();
  await bot.idle();
  expect(ideaPosts()).toHaveLength(3);
  expect(ideaPosts()[2]).toMatchObject({ channel: await museChannel(), buttons: { length: 2 } });
  world.engine.makeCard(second!.id);
  await until("the new post says so", () => ideaPosts()[2]!.content.includes("On the board"));
  expect(two!.buttons).toHaveLength(2);
});

test("an idea from before there were summaries looks as it did, and the longest fits in one message", async () => {
  await create({ muse: true });
  const add = (number: number, more: Partial<Idea>) =>
    world.store.putIdea({ id: `${number}`, companyId: world.company.id, number, title: "T", body: "B", status: "open", reason: null, cardId: null, createdAt: 1, updatedAt: 1, ...more });
  add(1, {});
  add(2, { title: "t".repeat(60), summary: "s".repeat(140), body: `${"b".repeat(1499)}!` });
  const [old, long] = await until("both are posted", () => ideaPosts().length === 2 && ideaPosts());
  expect(old!.content).toBe("**Idea 1: T**\n\nB");
  expect(long!.content).toEndWith("b!");
  // Posted without its summary, and not again because it has one now.
  add(1, { summary: "S" });
  bot.ready();
  await bot.idle();
  expect(ideaPosts()).toHaveLength(2);
  expect(old!.content).toBe("**Idea 1: T**\n\nB");
});

// ---- The Coach --------------------------------------------------------------------

test("the Coach's weekly words and suggestion are in their channel, once, with buttons that work", async () => {
  await create({ muse: true, coach: true });
  const coach = world.agent("coach");
  const card = world.add("One");
  world.store.updateCard(card.id, { column: "done" });
  world.store.putMessage(newMessage({ companyId: card.companyId, cardId: card.id, from: world.agent("infosec").id, to: world.agent("pm").id, kind: "report", body: "Fine" }));
  world.script = (request) =>
    request.role === "coach"
      ? call(request, "submit_coaching", { week: "**2 of 3** tasks were sent back.", suggestion: { title: "A check", summary: "No more wrong_dates.", body: "It repeats." }, bubble: "b" }).then(() => ok())
      : undefined;
  // Told later, and not again after that.
  discord.offline = true;
  world.now += 7 * 24 * 3_600_000;
  world.now = new Date(world.now).setHours(8);
  world.engine.poke();
  const idea = await until("there is a suggestion", () => world.store.ideas(card.companyId)[0]);
  await world.quiet();
  discord.offline = false;
  const post = await posted("**Idea 1: A check**\n\nNo more wrong\\_dates.\n\nIt repeats.");
  await bot.stop();
  await world.restart();
  connect();
  await bot.idle();
  const theirs = () => discord.posts.filter(({ as }) => as === coach.name);
  expect(theirs()).toMatchObject([
    { channel: channel("coach"), content: expect.stringContaining(`I'm ${coach.name}, Coach at Testers`) },
    { channel: channel("coach"), content: "**2 of 3** tasks were sent back." },
    { channel: channel("coach"), buttons: [{ label: "Make it a card" }, { label: "Pass" }] },
  ]);

  await bot.pressed(press, OWNER, post.id, `pass:${idea.id}`);
  expect(discord.asked).toEqual([`send-pass:${idea.id}`]);
  await bot.submitted(press, OWNER, `send-pass:${idea.id}`, "Not now");
  await until("the post says so", () => post.content.endsWith("-# Passed."));
  expect(post.buttons).toBeUndefined();
  expect(theirs()).toHaveLength(3);
});

const suggest = (id: string, number: number) =>
  world.store.putIdea({ id, companyId: world.company.id, number, by: "coach", title: id, body: "It repeats.", status: "open", reason: null, cardId: null, createdAt: 1, updatedAt: 1 });

test("an open suggestion is shown again when the Coach's channel was removed", async () => {
  await create({ coach: true });
  suggest("A check", 1);
  await posted("It repeats.");
  discord.remove("coach");
  bot.ready();
  await until("it's in the new channel", () => ideaPosts().length === 2);
  expect(ideaPosts()[1]).toMatchObject({ as: world.agent("coach").name, channel: channel("coach"), buttons: { length: 2 } });
});

test("what the Janitor tells is only for the website", async () => {
  await create();
  const before = discord.posts.length;
  const janitor = world.agent("janitor");
  world.store.putMessage(newMessage({ companyId: world.company.id, cardId: null, from: janitor.id, to: "user", kind: "report", body: "Threw away 2 GB: `target/old`.", bubble: "All swept up!" }));
  // Something that is posted shows that the bot has come past it.
  write(channel(), "Hello");
  await until("the PM has answered", () => discord.posts.length > before);
  await bot.idle();
  expect(discord.posts.filter(({ content, as }) => content.includes("Threw away") || as === janitor.name)).toEqual([]);
});
