// Bugs: QA makes them happen before anybody designs a fix.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { RunRequest, RunResult } from "../runner/types.ts";
import { call, ok, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async () => (world = await World.create());

const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const turnsOf = (tool: string) => world.requests.filter((request) => isTurn(request, tool));
const jobs = (id: string) => world.store.cardJobs(id).map(({ kind }) => kind);
const HOW = "## How QA reproduced the bug\n\n**Reproduced.**\n\n1. Open the page";

test("a bug is reproduced before the design, and whoever works on it reads how", async () => {
  await create();
  const { id } = world.add("The button is broken [bug] [fail-qa-forever]");
  // The Architect rewrites the task on the way there.
  await world.needs(id, "stuck");
  expect(jobs(id).slice(0, 4)).toEqual(["pm.review", "qa.reproduce", "architect.design", "dev.work"]);
  expect(turnsOf("submit_reproduction")).toMatchObject([{ role: "qa", access: "test" }]);
  expect(turnsOf("submit_reproduction")[0]!.tools.map(({ name }) => name)).toEqual(["submit_reproduction", "ask_owner"]);
  expect(world.card(id).reproduction).toStartWith("**Reproduced.**\n\n1. Open the page");
  const [pm, qa, architect] = [world.agent("pm").id, world.agent("qa").id, world.agent("architect").id];
  expect(world.store.cardMessages(id).slice(0, 2)).toMatchObject([
    { from: pm, to: qa, kind: "handoff" },
    { from: qa, to: architect, body: world.card(id).reproduction! },
  ]);
  const jobsThatNeedIt = ["Design this card", "Build this task", "QA found problems", "Test this task", "This task has failed QA"];
  for (const job of jobsThatNeedIt) {
    const prompts = world.requests.map(({ prompt }) => prompt).filter((prompt) => prompt.startsWith(`# Your job\n\n${job}`));
    expect(prompts.length).toBeGreaterThan(0);
    for (const prompt of prompts) expect(prompt).toContain(HOW);
  }
});

test("what QA leaves behind isn't committed, and the owner's changes don't reproduce it again", async () => {
  await create();
  let left = false;
  world.script = (request) => {
    if (isTurn(request, "submit_design")) left ||= existsSync(join(request.cwd, "reproduce-scratch.txt"));
    return undefined;
  };
  const { id } = world.add("The button is broken [bug]");
  await world.needs(id, "approval");
  expect(left).toBe(false);
  for (const tool of ["sign_off", "submit_report"]) expect(turnsOf(tool)[0]!.prompt).toContain(HOW);
  for (const { prompt } of world.requests) expect(prompt).not.toMatch(/nobody knows its cause|couldn't make the bug happen/);
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("fake-work/");
  expect(patch).not.toContain("reproduce-scratch");

  world.engine.requestChanges(id, "Make it faster");
  await until("there is another design", () => turnsOf("submit_design").length === 2);
  expect(jobs(id).filter((kind) => kind === "qa.reproduce")).toHaveLength(1);
  expect(turnsOf("submit_design")[1]!.prompt).toContain(HOW);
});

test("a bug that doesn't happen goes on to the Architect too", async () => {
  await create();
  world.script = (request) =>
    isTurn(request, "submit_reproduction")
      ? call(request, "submit_reproduction", { reproduced: false, report: "I pressed it 50 times.", bubble: "b" }).then(() => ok())
      : undefined;
  const { id } = world.add("The button is broken [bug]");
  const card = await world.needs(id, "approval");
  expect(card.reproduction).toBe("**Not reproduced.**\n\nI pressed it 50 times.");
  const { prompt } = turnsOf("submit_design")[0]!;
  expect(prompt).toContain("## QA could not reproduce the bug\n\n**Not reproduced.**\n\nI pressed it 50 times.");
  expect(prompt).not.toContain("How QA reproduced");
  expect(prompt).toContain("nobody knows its cause yet");
  expect(turnsOf("submit_report")[0]!.prompt).toContain("Say that QA couldn't make the bug happen");
});

test("QA can ask the owner, and goes on after a restart", async () => {
  await create();
  world.script = (request) =>
    isTurn(request, "submit_reproduction") && turnsOf("submit_reproduction").length === 1
      ? (request.onSession("bug-session"), call(request, "ask_owner", { question: "Which browser?", bubble: "b" }).then(() => ok()))
      : undefined;
  const { id } = world.add("The button is broken [bug]");
  const { column } = await world.needs(id, "question");
  expect(column).toBe("design");
  await world.restart();
  const { messageId } = world.card(id).needsYou!;
  world.engine.sendMessage(id, { to: "x", body: "Firefox", replyTo: messageId! });
  await world.needs(id, "approval");
  const [, second] = turnsOf("submit_reproduction");
  expect(second!.resumeSessionId).toBe("bug-session");
  expect(second!.prompt).toContain("Firefox");
  expect(world.card(id).reproduction).toStartWith("**Reproduced.**");
});

test("a crash while QA reproduces it leaves nothing behind", async () => {
  await create();
  world.script = (request) =>
    isTurn(request, "submit_reproduction")
      ? writeFile(join(request.cwd, "half.txt"), "x").then(
          () => new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted")))),
        )
      : undefined;
  const { id } = world.add("The button is broken [bug]");
  const { cwd } = await until("the turn has begun", () => turnsOf("submit_reproduction")[0]);
  await until("it left something", () => existsSync(join(cwd, "half.txt")));
  let found: string[] = [];
  world.script = (request) => {
    if (isTurn(request, "submit_reproduction")) found = readdirSync(request.cwd);
    return undefined;
  };
  await world.restart();
  await world.needs(id, "approval");
  expect(found.sort()).toEqual([".git", "README.md"]);
});

test("a card can't ask for a mock-up and be a bug", async () => {
  await create();
  let refusal = "";
  let stored: string | null = null;
  world.script = (request) => {
    if (!isTurn(request, "submit_requirements")) return undefined;
    const submit = (input: object) => call(request, "submit_requirements", { requirements: "R", bubble: "b", ...input });
    return submit({ bug: true, mockup: true })
      .catch((error) => {
        refusal = error.message;
        stored = world.card(id).requirements;
        return submit({ bug: true });
      })
      .then(() => ok());
  };
  const { id } = world.add("The button is broken");
  await world.needs(id, "approval");
  expect(refusal).toContain("Choose one");
  expect(stored).toBeNull();
  expect(jobs(id).slice(0, 3)).toEqual(["pm.review", "qa.reproduce", "architect.design"]);
});

test("a card that isn't a bug goes straight to the Architect", async () => {
  await create();
  const { id } = world.add("Add a thing");
  const card = await world.needs(id, "approval");
  expect(jobs(id).slice(0, 2)).toEqual(["pm.review", "architect.design"]);
  expect(card.reproduction).toBeUndefined();
  for (const { prompt } of world.requests) expect(prompt).not.toMatch(/How QA reproduced|QA could not reproduce/);
});
