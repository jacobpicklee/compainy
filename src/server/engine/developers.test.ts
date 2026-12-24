// Two developers, who build cards at the same time.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { fromSnapshot, waitingFor } from "../../web/lib/state.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import { cleaning } from "./janitor.ts";
import { call, ok, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());

const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const developers = () => world.store.agents(world.company.id).filter(({ role }) => role === "senior_dev");
const builderOf = (id: string) => world.store.task(id)?.assigneeId;
const jobs = (id: string) => world.store.cardJobs(id).map(({ kind, state }) => `${kind} ${state}`);

/** Developers begin, and hand in only when they are told to. By the number of the card. */
async function create(options: { turns: number }) {
  world = await World.create();
  world.engine.updateSettings({ maxConcurrentTurns: options.turns });
  const turns = new Map<number, { request: RunRequest; handIn(): void }>();
  world.script = (request) => {
    if (!isTurn(request, "submit_work")) return undefined;
    const go = Promise.withResolvers<void>();
    turns.set(Number(request.cwd.match(/card-(\d+)$/)![1]), { request, handIn: go.resolve });
    return Promise.race([
      go.promise.then(async () => {
        await writeFile(join(request.cwd, `${crypto.randomUUID()}.txt`), "work\n");
        await call(request, "submit_work", { summary: "s", bubble: "b" });
        return ok();
      }),
      new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted")))),
    ]);
  };
  return turns;
}

test("two cards are built at the same time, by different people in folders of their own", async () => {
  const turns = await create({ turns: 4 });
  const [one, two] = [world.add("One").id, world.add("Two").id];
  await until("both are being built", () => turns.size === 2);
  expect(new Set([builderOf(one), builderOf(two)])).toEqual(new Set(developers().map(({ id }) => id)));
  expect(turns.get(1)!.request.cwd).not.toBe(turns.get(2)!.request.cwd);
  for (const { handIn } of turns.values()) handIn();
  await Promise.all([world.needs(one, "approval"), world.needs(two, "approval")]);
});

test("a card that nobody has started goes to whoever is free first, and a fix stays with whoever built the card", async () => {
  const turns = await create({ turns: 5 });
  const [one, two, three] = [world.add("One").id, world.add("Two [fail-qa]").id, world.add("Three").id];
  await until("the third waits for a developer", () => turns.size === 2 && jobs(three).includes("dev.work queued"));
  expect(builderOf(three)).toBe(builderOf(one)!);
  turns.get(2)!.handIn();
  await until("the third is being built", () => turns.has(3));
  expect(builderOf(three)).toBe(builderOf(two)!);

  // The second comes back while its developer builds the third. The other one is free, and still doesn't get it.
  await until("QA has found something", () => jobs(two).includes("dev.fix queued"));
  turns.get(1)!.handIn();
  await world.needs(one, "approval");
  expect(jobs(two)).toContain("dev.fix queued");
  turns.delete(2);
  turns.get(3)!.handIn();
  (await until("the fix has begun", () => turns.get(2))).handIn();
  await Promise.all([two, three].map((id) => world.needs(id, "approval")));
  const built = world.store.cardJobs(two).filter(({ kind }) => kind.startsWith("dev."));
  expect(built.map(({ kind, agentId }) => [kind, agentId])).toEqual([["dev.work", builderOf(two)!], ["dev.fix", builderOf(two)!]]);
});

test("a card is checked before another one is begun, even if that one has waited longer", async () => {
  const turns = await create({ turns: 4 });
  const [one, , three] = [world.add("One").id, world.add("Two").id, world.add("Three").id];
  await until("the third waits for a developer", () => turns.size === 2 && jobs(three).includes("dev.work queued"));
  world.engine.updateSettings({ maxConcurrentTurns: 2 });
  turns.get(1)!.handIn();
  await world.needs(one, "approval");
  expect(turns.has(3)).toBe(false);
  await until("the third is being built", () => turns.has(3));
});

test("a card that builds on another waits until that is merged, and then has its work", async () => {
  const turns = await create({ turns: 4 });
  const script = world.script;
  const refused: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "pass_on")) return script(request);
    const pass = async () => {
      if (request.prompt.includes("## Card 2:")) {
        expect(request.prompt).toContain('- Card 1, "One" (in progress)');
        for (const after of [[2], [9]]) await call(request, "pass_on", { after, bubble: "b" }).catch((error) => refused.push(error.message));
        await call(request, "pass_on", { after: [1], bubble: "b" });
      } else {
        if (request.prompt.includes("## Card 3:")) await call(request, "pass_on", { after: [2], bubble: "b" });
        else await call(request, "pass_on", { bubble: "b" });
      }
      return ok();
    };
    return pass();
  };
  const one = world.add("One").id;
  await until("the first is being built", () => turns.has(1));
  const [two, three] = [world.add("Two").id, world.add("Three").id];
  await until("both are passed on", () => jobs(two).includes("dev.work queued") && jobs(three).includes("dev.work queued"));
  expect(refused).toEqual(["There is no other card 2.", "There is no other card 9."]);
  expect(world.engine.waitsOn(world.card(three), one)).toBe(true);

  turns.get(1)!.handIn();
  await world.needs(one, "approval");
  await world.restart();
  await Bun.sleep(100);
  expect([...turns.keys()]).toEqual([1]);
  await world.engine.approve(one);
  const { request } = await until("the second is being built", () => turns.get(2));
  const { patch } = await world.engine.diff(one);
  const file = patch.match(/[\w-]+\.txt/)![0];
  expect(existsSync(join(request.cwd, file))).toBe(true);

  // Cancelled is over too.
  expect(turns.has(3)).toBe(false);
  await world.engine.cancel(two);
  await until("the third is being built", () => turns.has(3));
});

test("a mock-up waits for the other card too, and neither holds up the Janitor", async () => {
  world = await World.create();
  let before: string[] | null = null;
  world.script = (request) => {
    if (isTurn(request, "pass_on") && request.prompt.includes("## Card 2:")) {
      return call(request, "pass_on", { after: [1], mockup: true, builder: "uiux", bubble: "b" }).then(() => ok());
    }
    if (isTurn(request, "submit_mockup")) before ??= readdirSync(join(request.cwd, "fake-work"));
    return undefined;
  };
  const one = world.add("One").id;
  await world.needs(one, "approval");
  const two = world.add("Two").id;
  await until("the mock-up waits", () => jobs(two).includes("uiux.mockup queued") && world.engine.running.size === 0);
  await Bun.sleep(100);
  expect(jobs(two)).toContain("uiux.mockup queued");
  expect(world.card(two).column).toBe("design");
  expect((await cleaning(world.engine, world.company.id)).blocked).toBeNull();
  const { cards, tasks } = fromSnapshot(world.engine.snapshot(world.company.id));
  expect(waitingFor(world.card(two), { cards, tasks }).map(({ id }) => id)).toEqual([one]);

  await world.engine.approve(one);
  await world.needs(two, "question");
  expect(before!).toEqual(["card-1.txt"]);
});

test("two cards can't wait for each other", async () => {
  await create({ turns: 4 });
  const script = world.script;
  const said: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "pass_on")) return script(request);
    const other = request.prompt.includes("## Card 1:") ? 2 : 1;
    const pass = async () => {
      await call(request, "pass_on", { after: [other], bubble: "b" }).catch(async (error) => {
        said.push(error.message);
        await call(request, "pass_on", { bubble: "b" });
      });
      return ok();
    };
    return pass();
  };
  await world.engine.updateCompany(world.company.id, { paused: true });
  const [, two] = [world.add("One"), world.add("Two").id];
  await world.engine.updateCompany(world.company.id, { paused: false });
  await until("the second is being built", () => jobs(two).includes("dev.work running"));
  expect(said).toEqual(["Card 1 waits for this one, so this one can't wait for it. Leave it out."]);
});

test("a company from when there was one developer gets a second one, once, who works like the first", async () => {
  world = await World.create();
  const company = { ...world.company, id: crypto.randomUUID() };
  world.store.putCompany(company);
  const [first] = developers();
  for (const agent of world.store.agents(world.company.id)) {
    if (agent.role !== "senior_dev" || agent.id === first!.id) world.store.putAgent({ ...agent, id: crypto.randomUUID(), companyId: company.id, ...(agent.role === "senior_dev" && { effort: "max" }) });
  }
  world.company = company;
  expect(developers()).toHaveLength(1);
  await world.restart();
  const both = developers();
  expect(both).toMatchObject([{ name: first!.name, effort: "max" }, { model: first!.model, effort: "max", activity: { state: "idle" } }]);
  expect(both[1]!.name).not.toBe(first!.name);
  // Nor the same hair, which the lowest bit picks.
  expect(new Set(both.map(({ spriteSeed }) => spriteSeed % 2)).size).toBe(2);
  await world.restart();
  expect(developers()).toEqual(both);
});
