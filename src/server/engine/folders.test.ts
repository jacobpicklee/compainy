import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { CompanySettings } from "../../shared/types.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import type { EngineOptions } from "./index.ts";
import { ok, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
let folder: string;
afterEach(() => world.destroy());
const create = async (options: Partial<EngineOptions> = {}) => {
  world = await World.create({ lookAgainMs: 20, ...options });
  folder = join(world.root, "browser");
};
const settings = (patch: Partial<CompanySettings>) => world.engine.updateCompany(world.company.id, { settings: patch });
/** Waits until the card says that it's held, and makes sure that nothing starts all the same. */
const held = async (id: string, why: string) => {
  const { needsYou } = await world.needs(id, "stuck");
  expect(needsYou).toMatchObject({ messageId: null });
  expect(needsYou!.text).toContain(why);
  const before = [world.requests.length, world.commands.length];
  await Bun.sleep(100);
  expect([world.requests.length, world.commands.length]).toEqual(before);
};

test("a missing folder holds the cards back, on one of them, until it's filled", async () => {
  await create();
  await settings({ readPaths: [folder] });
  const { id } = world.add("Add a thing");
  const second = world.add("Another");
  await held(id, `${folder} is missing`);
  expect(world.requests).toEqual([]);
  expect(world.card(id).column).toBe("inbox");
  expect(world.card(second.id).needsYou).toBeNull();
  expect(world.engine.retry(id).needsYou?.text).toContain("is missing");

  await mkdir(folder);
  await until("it says that the folder is empty", () => world.card(id).needsYou?.text.includes(`${folder} is empty`));
  await writeFile(join(folder, ".DS_Store"), "");
  await held(id, `${folder} is empty`);
  await writeFile(join(folder, "chrome"), "");
  await world.needs(id, "approval");
});

test("a missing folder to write to holds the cards back until it's out of the settings", async () => {
  await create({ lookAgainMs: undefined });
  await settings({ writePaths: [folder] });
  const { id } = world.add("Add a thing");
  await held(id, `${folder} is missing`);
  await settings({ writePaths: [] });
  await world.needs(id, "approval");
});

test("an empty folder to write to and a file hold nothing back", async () => {
  await create();
  await mkdir(join(folder, "cache"), { recursive: true });
  const file = join(world.root, "notes.txt");
  await writeFile(file, "");
  await settings({ writePaths: [join(folder, "cache")], readPaths: [file, join(folder, "cache")] });
  await world.needs(world.add("Add a thing").id, "approval");
});

test("what is running goes on, and the owner still gets answers, while the next step waits", async () => {
  await create();
  await mkdir(folder);
  await settings({ writePaths: [folder] });
  let release = () => {};
  const gate = new Promise<void>((resolve) => (release = resolve));
  let first: RunRequest | undefined;
  world.script = (request) => {
    if (first) return;
    first = request;
    return gate.then((): RunResult => ok("error")); // So it gets another turn, which has to wait.
  };
  const { id } = world.add("Add a thing");
  await until("the PM is at work", () => first);
  await rm(folder, { recursive: true });
  world.engine.poke();
  await Bun.sleep(50);
  expect(first!.signal.aborted).toBe(false);
  release();
  await held(id, "is missing");

  world.engine.sendMessage(id, { to: world.agent("senior_dev").id, body: "How is it going?" });
  world.engine.tell(world.company.id, "Hi");
  const answers = (cardId: string | null) =>
    world.store.recentTurns(world.company.id, 50).filter((turn) => turn.cardId === cardId && turn.endedAt && turn.job !== "pm.review");
  await until("both were answered", () => answers(id).length === 1 && answers(null).length === 1);
  await held(id, "is missing");
});

test("the check waits for a missing folder, also when the budget is used up", async () => {
  await create();
  await mkdir(folder);
  await settings({ writePaths: [folder], checkCommand: "scripts/check.sh" });
  world.command = async () => {
    await rm(folder, { recursive: true });
    return { outcome: "error", output: "No browser" };
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "failed");
  world.command = async () => ({ outcome: "passed", output: "" });
  await settings({ dailyBudgetUsd: 0 });
  world.engine.retry(id);
  await held(id, "is missing");
  expect(world.commands).toHaveLength(1);

  await mkdir(folder);
  await until("the check ran", () => world.commands.length === 2);
  await held(id, "budget");
  await settings({ dailyBudgetUsd: 25 });
  await world.needs(id, "approval");
});

test("a used-up budget says what it always said, and goes before a missing folder", async () => {
  await create();
  await settings({ readPaths: [folder], dailyBudgetUsd: 0 });
  const { id } = world.add("Add a thing");
  await world.needs(id, "stuck");
  expect(world.card(id).needsYou).toEqual({
    reason: "stuck",
    text: "Today's budget of $0 is used up. Raise it in the settings, or work carries on tomorrow.",
    messageId: null,
  });
  await settings({ dailyBudgetUsd: 25 });
  await until("it tells of the folder", () => world.card(id).needsYou?.text.includes("is missing"));
  await settings({ readPaths: [], dailyBudgetUsd: 0 });
  await until("it tells of the budget", () => world.card(id).needsYou?.text.includes("budget"));
  await settings({ dailyBudgetUsd: 25 });
  await world.needs(id, "approval");
});
