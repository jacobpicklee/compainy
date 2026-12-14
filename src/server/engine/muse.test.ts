import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Idea } from "../../shared/types.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import type { EngineOptions } from "./index.ts";
import { ideasPrompt } from "./prompts.ts";
import { call, ok, ownerGit, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async (options?: Partial<EngineOptions>) => (world = await World.create(options));

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const isDaily = (request: RunRequest) => isTurn(request, "suggest_ideas") && !isTurn(request, "reply");
const daily = () => world.requests.filter(isDaily);
const chats = () => world.requests.filter((request) => request.role === "muse" && isTurn(request, "reply"));
const ideas = () => world.store.ideas(world.company.id);
const answersTo = (id: string) => world.store.recentMessages(world.company.id, 500).filter((message) => message.replyTo === id);
const staff = (hired: boolean) => world.engine.staff(world.company.id, { role: "muse", hired });
const tell = (body: string) => world.engine.tell(world.company.id, body, world.agent("muse").id);
const untilAborted = (request: RunRequest) =>
  new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));
/** Moves the clock, and lets the engine look at it. */
const at = (time: number) => {
  world.now = time;
  world.engine.poke();
};
const nine = () => new Date(world.now).setHours(9, 0, 0, 0);
const quietly = async () => {
  await Bun.sleep(50);
  await world.quiet();
};
const addIdea = (number = world.store.lastIdeaNumber(world.company.id) + 1) => {
  const idea = { id: crypto.randomUUID(), companyId: world.company.id, number, title: `Idea ${number}`, body: `Body ${number}`, status: "open", reason: null, cardId: null, createdAt: 1, updatedAt: 1 } as const;
  world.store.putIdea(idea);
  return idea;
};

// ---- Once a day ----------------------------------------------------------------

test("Muse suggests ideas once a day from nine, also after a restart or when the Mac was off", async () => {
  await create();
  await writeFile(join(world.repo, "AGENTS.md"), "This is a game about frogs.");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Agents");
  at(nine() - 60_000);
  await quietly();
  expect(daily()).toHaveLength(0);

  at(nine());
  await until("there are ideas", () => ideas().length === 2);
  await world.quiet();
  const muse = world.agent("muse");
  expect(daily()[0]).toMatchObject({ role: "muse", model: "claude-opus-5-5", effort: "medium", access: "read" });
  expect(daily()[0]!.prompt).toContain("This is a game about frogs.");
  expect(ideas()).toMatchObject([{ number: 1, status: "open", title: "A postcard from yesterday", summary: "The nicest thing from the day before greets you when you come back." }, { number: 2 }]);
  expect(world.engine.snapshot(world.company.id)).toMatchObject({ ideas: ideas(), todayUsd: 0.01 });
  expect(world.store.recentMessages(world.company.id, 1)).toMatchObject([{ from: muse.id, to: "user", bubble: "I had the strangest dream!" }]);
  expect(world.agent("muse").activity.state).toBe("idle");
  expect(world.store.recentTurns(world.company.id, 5)).toMatchObject([{ agentId: muse.id, job: "ideas", cardId: null, outcome: "completed" }]);
  expect((await ownerGit(world.repo, "worktree", "list")).split("\n")).toHaveLength(1);

  at(nine() + 8 * HOUR);
  await world.restart();
  await quietly();
  expect(daily()).toHaveLength(1);

  // Three days off, and then on in the afternoon: one turn, not three.
  world.engine.makeCard(ideas()[0]!.id);
  world.engine.passOnIdea(ideas()[1]!.id, "Too dark");
  await world.crash();
  world.now = nine() + 3 * DAY + 6 * HOUR;
  await world.boot();
  await until("there are more", () => ideas().length === 4);
  await quietly();
  expect(daily()).toHaveLength(2);
  const { prompt } = daily()[1]!;
  expect(prompt).toContain('Idea 1, "A postcard from yesterday": the owner made it card 1');
  expect(prompt).toContain('Idea 2, "Night mode after sunset": the owner passed on it, because: Too dark');
  expect(prompt).toContain('Card 1, "A postcard from yesterday"');
});

test("Muse waits while the company is paused, over budget or held back by a plan limit", async () => {
  await create();
  const { id } = world.company;
  world.engine.staff(id, { role: "coach", hired: false });
  await world.engine.updateCompany(id, { paused: true });
  at(nine());
  await quietly();
  expect(world.engine.status().queuedJobs).toBe(1);
  await world.engine.updateCompany(id, { paused: false, settings: { dailyBudgetUsd: 0 } });
  await quietly();
  world.store.set("limits", { x: { type: "x", utilization: 0.9, resetsAt: Date.now() + 60_000, rejected: false, usingOverage: false, at: Date.now() } });
  await world.engine.updateCompany(id, { settings: { dailyBudgetUsd: 5 } });
  await quietly();
  expect(daily()).toHaveLength(0);
  world.engine.updateSettings({ usagePauseAt: 0.95 });
  await until("there are ideas", () => ideas().length);
});

test("Muse comes after the cards, and takes a place among the turns", async () => {
  await create();
  world.engine.updateSettings({ maxConcurrentTurns: 1 });
  world.script = (request) => (isTurn(request, "submit_requirements") || isDaily(request) ? untilAborted(request) : undefined);
  const card = world.add("One");
  at(nine());
  await until("the PM is at work", () => world.engine.isBusy(world.agent("pm").id));
  await Bun.sleep(50);
  expect(daily()).toHaveLength(0);
  await world.engine.cancel(card.id);
  await until("Muse is at work", () => daily().length);
  world.add("Two");
  await Bun.sleep(50);
  expect(world.requests.at(-1)!.role).toBe("muse");
});

test("with nine open ideas, the day is skipped at no cost", async () => {
  await create();
  for (let i = 0; i < 9; i++) addIdea();
  at(nine());
  await quietly();
  world.engine.passOnIdea(ideas()[0]!.id);
  await quietly();
  expect(daily()).toHaveLength(0);
  at(nine() + DAY);
  await until("there are more", () => ideas().length === 11);
});

test("a turn that fails gets one more try, also after a restart, and then it's over until the next day", async () => {
  await create();
  let fails = true;
  world.script = (request) => {
    if (!isDaily(request) || !fails) return;
    request.onSession("s1");
    return daily().length === 1 ? untilAborted(request) : Promise.resolve(ok());
  };
  at(nine());
  await until("Muse is at work", () => daily().length);
  await world.restart();
  await until("Muse gave up", () => world.store.events(world.company.id, 0, 1000).some(({ body }) => body.type === "log" && body.text.includes("didn't hand in any ideas")));
  // The first was cut off by the restart, which is no failure.
  expect(daily().map(({ resumeSessionId }) => resumeSessionId)).toEqual([null, "s1", "s1"]);
  expect(daily()[2]!.prompt).toStartWith("Your turn ended without any ideas.");
  await quietly();
  expect(daily()).toHaveLength(3);
  fails = false;
  at(nine() + DAY);
  await until("there are ideas", () => ideas().length);
  expect(daily()[3]!.resumeSessionId).toBeNull();
});

test("a second try isn't made up for on another day", async () => {
  await create({ retryDelayMs: 60_000 });
  world.script = (request) => (isDaily(request) && daily().length === 1 ? Promise.resolve(ok("error")) : undefined);
  at(nine());
  await until("it failed", () => world.store.recentTurns(world.company.id, 5)[0]?.outcome === "error");
  await quietly();
  at(nine() + DAY);
  await until("there are ideas", () => ideas().length === 2);
  await quietly();
  expect(daily()).toHaveLength(2);
});

test("at most three ideas, at least none, and only once", async () => {
  await create();
  const idea = { title: "T", summary: "S", body: "B" };
  const refusals: string[] = [];
  const refused = (error: Error) => void refusals.push(error.message);
  world.script = (request) =>
    isDaily(request)
      ? (async () => {
          await call(request, "suggest_ideas", { ideas: [idea, idea, idea, idea], bubble: "b" }).catch(refused);
          await call(request, "suggest_ideas", { ideas: [], bubble: "b" });
          await call(request, "suggest_ideas", { ideas: [idea], bubble: "b" }).catch(refused);
          return ok();
        })()
      : undefined;
  at(nine());
  await until("Muse is done", () => refusals.length === 2);
  expect(refusals[0]).toContain("wasn't called correctly");
  expect(refusals[1]).toContain("already handed in");
  await quietly();
  expect(daily()).toHaveLength(1);
  expect(ideas()).toEqual([]);
  expect(world.store.recentMessages(world.company.id, 5)).toEqual([]);
});

test("a title or summary that's too long or missing is refused, and Muse hears which and how long it may be", async () => {
  await create();
  const refusals: string[] = [];
  const fits = { title: "t".repeat(60), summary: "s".repeat(140), body: "B" };
  world.script = (request) =>
    isDaily(request)
      ? (async () => {
          for (const wrong of [{ title: "t".repeat(61) }, { summary: "s".repeat(141) }, { summary: undefined }]) {
            await call(request, "suggest_ideas", { ideas: [{ ...fits, ...wrong }], bubble: "b" }).catch((error) => refusals.push(error.message));
          }
          await call(request, "suggest_ideas", { ideas: [fits], bubble: "b" });
          return ok();
        })()
      : undefined;
  at(nine());
  await until("there is an idea", () => ideas().length);
  expect(refusals).toEqual([
    expect.stringMatching(/<=60 characters[^]*ideas\[0\]\.title/),
    expect.stringMatching(/<=140 characters[^]*ideas\[0\]\.summary/),
    expect.stringMatching(/expected string[^]*ideas\[0\]\.summary/),
  ]);
  expect(ideas()).toMatchObject([fits]);
});

test("Muse sees their older ideas in short", () => {
  const idea = (number: number, more: Partial<Idea> = {}): Idea => ({ id: `${number}`, companyId: "co", number, title: `T${number}`, summary: `Summary ${number}.`, body: `Body ${number}.`, status: "passed", reason: null, cardId: null, createdAt: 1, updatedAt: 1, ...more });
  const prompt = ideasPrompt([], [idea(1), idea(2, { summary: undefined }), ...Array.from({ length: 20 }, (_, i) => idea(i + 3))], []);
  expect(prompt).toContain('- Idea 1, "T1": the owner passed on it\n  Summary 1.\n- Idea 2, "T2": the owner passed on it\n- Idea 3, "T3": the owner passed on it\n  Body 3.\n');
});

// ---- Deciding --------------------------------------------------------------------

test("an idea becomes a card or is passed on, and the owner may change their mind once", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { paused: true });
  const [first, second] = [addIdea(), addIdea()];
  const card = world.engine.makeCard(first.id);
  expect(card).toMatchObject({ title: "Idea 1", body: "Body 1", column: "inbox" });
  expect(world.store.idea(first.id)).toMatchObject({ status: "card", cardId: card.id });
  expect(() => world.engine.makeCard(first.id)).toThrow("Idea 1 is on the board already, as card 1.");
  expect(() => world.engine.passOnIdea(first.id)).toThrow("on the board already");
  expect(world.engine.passOnIdea(second.id, "No")).toMatchObject({ status: "passed", reason: "No" });
  expect(() => world.engine.passOnIdea(second.id)).toThrow("Idea 2 was passed on already.");
  world.engine.makeCard(second.id);
  expect(world.store.idea(second.id)).toMatchObject({ status: "card", reason: null });
  expect(world.store.cards(world.company.id)).toHaveLength(2);
  expect(() => world.engine.makeCard("nope")).toThrow("doesn't exist");
});

test("the snapshot has every open idea and the newest 50 that were decided", async () => {
  await create();
  for (let i = 0; i < 53; i++) world.store.putIdea({ ...addIdea(), status: i ? "passed" : "open", updatedAt: i });
  expect(world.engine.snapshot(world.company.id).ideas.map(({ number }) => number)).toEqual([1, ...Array.from({ length: 50 }, (_, i) => i + 4)]);
});

// ---- Talking -----------------------------------------------------------------------

test("the owner talks with Muse and the PM at the same time, also while paused", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { paused: true });
  addIdea();
  addIdea();
  world.store.putIdea({ ...addIdea(), summary: "Frogs sing." });
  let release = () => {};
  const hold = new Promise<void>((resolve) => (release = resolve));
  world.script = (request) => (isTurn(request, "create_card") ? hold.then(() => call(request, "reply", { message: "Hi", bubble: "b" })).then(() => ok()) : undefined);
  const toPm = world.engine.tell(world.company.id, "How is it going?");
  const toMuse = tell("Tell me more about the first");
  const reply = await until("Muse answered", () => answersTo(toMuse.id)[0]);
  expect(reply).toMatchObject({ from: world.agent("muse").id, to: "user", kind: "answer", body: "Imagine it with a little music." });
  expect(answersTo(toPm.id)).toEqual([]);
  release();
  await until("the PM answered", () => answersTo(toPm.id)[0]);

  const [muse] = chats();
  expect(muse!.tools.map(({ name }) => name)).toEqual(["read_card", "suggest_ideas", "make_card", "pass_on_idea", "reply"]);
  expect(muse!.prompt).toContain('- Idea 1, "Idea 1": open\n  Body 1');
  expect(muse!.prompt).toContain(`that is for ${world.agent("pm").name}, the Project Manager`);
  // The PM gets only the titles and summaries, and only Muse's own chat has what was said to them.
  const pm = world.requests.find((request) => isTurn(request, "create_card"))!;
  expect(pm.prompt).toContain('- Idea 1, "Idea 1"\n- Idea 2, "Idea 2"\n- Idea 3, "Idea 3": Frogs sing.');
  expect(pm.prompt).not.toContain("Body 1");
  const next = tell("Thanks");
  await until("Muse answered again", () => answersTo(next.id)[0]);
  expect(chats().at(-1)!.prompt).toContain("You: Imagine it with a little music.");
  expect(chats().at(-1)!.prompt).not.toContain("How is it going?");
});

test("Muse acts on the owner's word: more ideas, a card with their remarks, and passing", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { paused: true });
  const said = async (text: string) => {
    const { id } = tell(text);
    await until("Muse answered", () => answersTo(id)[0]);
  };
  await said("Something else? [ideas]");
  expect(ideas()).toMatchObject([{ number: 1, status: "open" }]);
  addIdea();
  await said("Not idea 2 [pass]");
  expect(ideas()[1]).toMatchObject({ status: "passed", reason: "It isn't for us." });
  const refusals: string[] = [];
  world.script = (request) =>
    (async () => {
      await call(request, "make_card", { idea: 7 }).catch((error) => refusals.push(error.message));
      await call(request, "make_card", { idea: 1, body: "With music" });
      await call(request, "make_card", { idea: 1 }).catch((error) => refusals.push(error.message));
      await call(request, "suggest_ideas", { ideas: [], bubble: "b" }).catch((error) => refusals.push(error.message));
      await call(request, "reply", { message: "Done", bubble: "b" });
      return ok();
    })();
  await said("Build it, with music");
  expect(refusals).toEqual(["You have no idea 7.", "Idea 1 is on the board already, as card 1.", expect.stringContaining("wasn't called correctly")]);
  expect(world.store.cards(world.company.id)).toMatchObject([{ title: "A postcard from yesterday", body: "With music" }]);
});

test("a turn cut off after it made a card doesn't make it twice", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { paused: true });
  addIdea();
  world.script = (request) => (chats().length === 1 ? call(request, "make_card", { idea: 1 }).then(() => untilAborted(request)) : undefined);
  const { id } = tell("Build it");
  await until("the card is there", () => world.store.cards(world.company.id).length);
  await world.restart();
  await until("Muse answered", () => answersTo(id)[0]);
  expect(chats().at(-1)!.prompt).toContain('Made idea 1 card 1, "Idea 1".');
  expect(world.store.cards(world.company.id)).toHaveLength(1);
});

test("only the PM and a hired Muse can be written to", async () => {
  await create();
  const write = (to: string) => () => world.engine.tell(world.company.id, "Hi", to);
  expect(write(world.agent("qa").id)).toThrow("You can write to the Project Manager or to Muse");
  expect(write("nope")).toThrow("You can write to");
  staff(false);
  expect(write(world.agent("muse").id)).toThrow("Nobody has the job of Muse here any more");
  expect(world.store.recentMessages(world.company.id, 5)).toEqual([]);
});

// ---- Coming and going ----------------------------------------------------------------

test("letting Muse go stops both of their turns, answers what is open, and keeps the ideas", async () => {
  await create();
  const idea = addIdea();
  const turns: RunRequest[] = [];
  world.script = (request) => {
    if (request.role !== "muse") return;
    turns.push(request);
    return untilAborted(request);
  };
  at(nine());
  const { id } = tell("Hello?");
  await until("Muse does both", () => turns.length === 2);
  const { name } = staff(false);
  expect(turns.every(({ signal }) => signal.aborted)).toBe(true);
  expect(answersTo(id)).toMatchObject([{ from: "system", body: `${name} couldn't answer. They don't work here any more.` }]);
  for (const turn of turns) await expect(call(turn, "suggest_ideas", { ideas: [{ title: "T", summary: "S", body: "B" }], bubble: "b" })).rejects.toThrow("End your turn now");
  await quietly();
  expect(turns).toHaveLength(2);
  expect(world.agent("muse").activity.state).toBe("idle");
  expect(existsSync(join(world.home, "worktrees", world.company.id, "chat-muse"))).toBe(false);
  world.engine.makeCard(idea.id);

  // It's the same day, so whoever comes back has the rest of it off.
  world.script = () => undefined;
  expect(staff(true).name).toBe(name);
  await quietly();
  expect(daily()).toHaveLength(1);
  at(nine() + DAY);
  await until("there are new ideas", () => ideas().length === 3);
  staff(false);
  at(nine() + DAY);
  await quietly();
  expect(daily()).toHaveLength(2);
});

test("a message that waits for its turn is answered too when Muse goes", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0 } });
  const { id } = tell("Hello?");
  staff(false);
  expect(answersTo(id)).toMatchObject([{ from: "system" }]);
});

test("data from before there was a Muse works as it did, and the PM still answers what was asked then", async () => {
  await create();
  staff(false);
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0 } });
  const { id } = world.engine.tell(world.company.id, "Are you there?");
  expect(world.store.get(`chat:${world.company.id}`)).toMatchObject({ messageIds: [id] });
  await world.crash();
  const db = new Database(join(world.home, "compainy.db"));
  db.run("DROP TABLE ideas");
  db.run("DELETE FROM agents WHERE json_extract(data, '$.role') = 'muse'");
  db.close();
  world.now = nine();
  await world.boot();
  expect(world.engine.snapshot(world.company.id)).toMatchObject({ ideas: [], agents: { length: 10 } });
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 5 } });
  await until("the PM answered", () => answersTo(id)[0]);
  expect(world.requests.at(-1)!.prompt).not.toContain("Muse");
  expect(daily()).toHaveLength(0);
  staff(true);
  await until("there are ideas", () => ideas().length);
});
