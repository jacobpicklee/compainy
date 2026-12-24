// The UI/UX Engineer: mock-ups that the owner agrees to, and pictures of finished work.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { mkdir, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pictureFile } from "../pictures.ts";
import { png } from "../png.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import { call, ok, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async () => (world = await World.create());

const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const turnsOf = (tool: string) => world.requests.filter((request) => isTurn(request, tool));
const jobs = (id: string) => world.store.cardJobs(id).map(({ kind }) => kind);
const staff = (hired: boolean) => world.engine.staff(world.company.id, { role: "uiux", hired });
const untilAborted = (request: RunRequest) =>
  new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));
const answer = (id: string, body: string) => world.engine.sendMessage(id, { to: "x", body, replyTo: world.card(id).needsYou!.messageId! });
const shown = (id: string) => world.store.cardMessages(id).filter(({ kind, pictures }) => kind === "question" && pictures);
const pngOf = (width: number) => png({ width, height: 2, pixels: new Uint8Array(width * 8) }, 1);

async function picture(request: RunRequest, name: string, width = 2) {
  await mkdir(join(request.cwd, "compainy-pictures"), { recursive: true });
  await writeFile(join(request.cwd, "compainy-pictures", name), pngOf(width));
}
test("without the PM asking for one there is no mock-up, and nobody looks for one", async () => {
  await create();
  const { id } = world.add("Add a thing");
  const card = await world.needs(id, "approval");
  expect(jobs(id)).not.toContain("uiux.mockup");
  expect(card.mockup).toBeUndefined();
  expect(world.store.task(id)).not.toHaveProperty("pictures");
  expect(turnsOf("submit_work")[0]).toMatchObject({ role: "senior_dev" });
  expect(turnsOf("submit_work")[0]!.prompt).not.toContain("## The mock-up");
});

test("a mock-up the owner likes is shown to whoever builds it and those who check it, and nothing of it is committed", async () => {
  await create();
  const laidOut: Record<string, string[]> = {};
  world.script = (request) => {
    const folder = join(request.cwd, "compainy-pictures");
    laidOut[`${request.role} ${request.tools[0]!.name}`] = existsSync(folder) ? readdirSync(folder) : [];
    return undefined;
  };
  const { id } = world.add("Add a page [mockup]");
  const { needsYou, column } = await world.needs(id, "question");
  expect(column).toBe("design");
  const question = world.store.message(needsYou!.messageId!)!;
  expect(question).toMatchObject({ from: world.agent("uiux").id, to: "user", pictures: [{ caption: "The page on a phone", width: 240, height: 480 }, { width: 720 }] });
  expect(await pictureFile(world.home, question.pictures![0]!.id)!.exists()).toBe(true);
  expect(turnsOf("submit_mockup")[0]).toMatchObject({ role: "uiux", access: "code" });

  answer(id, "Looks good.");
  const card = await world.needs(id, "approval");
  expect(jobs(id).slice(0, 3)).toEqual(["pm.review", "uiux.mockup", "dev.work"]);
  expect(card.mockup).toEqual({ text: "One page with a bar at the top and the text below it.", pictures: question.pictures! });

  const both = ["mockup-1.png", "mockup-2.png"];
  expect(laidOut).toMatchObject({ "uiux submit_work": both, "qa submit_review": both, "reviewer submit_review": both });
  for (const request of [...turnsOf("submit_work"), ...turnsOf("submit_review")]) {
    expect(request.prompt).toContain("One page with a bar");
    expect(request.prompt).toContain("- `compainy-pictures/mockup-1.png`: The page on a phone");
  }

  const task = world.store.task(id)!;
  expect(task).toMatchObject({ assigneeId: world.agent("uiux").id, pictures: [{ caption: "The page on a phone" }, { caption: "The page on a desktop" }] });
  expect(world.store.cardMessages(id).filter(({ kind, pictures }) => kind === "handoff" && pictures)).toMatchObject([{ taskId: id, pictures: task.pictures! }]);

  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("fake-work/");
  for (const left of ["mockup-scratch", "compainy-pictures", ".png"]) expect(patch).not.toContain(left);
});

test("a mock-up can be changed first, also after a restart, and the owner's changes to the finished card need none", async () => {
  await create();
  const { id } = world.add("Add a page [mockup]");
  await world.needs(id, "question");
  await world.restart();
  expect(world.card(id).needsYou!.reason).toBe("question");
  expect(turnsOf("submit_mockup")).toHaveLength(1);

  answer(id, "Make the bar blue");
  await until("it is shown again", () => shown(id).length === 2);
  const [first, second] = turnsOf("submit_mockup");
  expect(second!.resumeSessionId).not.toBeNull();
  expect(second!.prompt).toContain("Make the bar blue");
  expect(second!.prompt).toContain("submit_mockup or finish_mockup");
  expect(second!.cwd).toBe(first!.cwd);
  await world.needs(id, "question");
  answer(id, "Looks good now");
  const card = await world.needs(id, "approval");
  expect(card.mockup!.pictures).toEqual(shown(id)[1]!.pictures!);
  expect(card.mockup!.pictures).not.toEqual(shown(id)[0]!.pictures!);

  await world.engine.requestChanges(id, "Bigger text");
  await until("they build it", () => turnsOf("submit_work").length === 2);
  expect(jobs(id).filter((kind) => kind === "uiux.mockup")).toHaveLength(1);
  expect(turnsOf("submit_work")[1]!.role).toBe("uiux");
  expect(turnsOf("submit_work")[1]!.prompt).toContain("## The mock-up that the owner agreed to");
});

test("a mock-up can't be finished without the owner's word, which is enough without a browser", async () => {
  await create();
  const errors: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_mockup")) return undefined;
    return (async () => {
      const finish = () => call(request, "finish_mockup", { agreed: "A list", bubble: "b" });
      if (turnsOf("submit_mockup").length === 1) {
        await finish().catch((error) => errors.push(error.message));
        const show = (pictures: object[]) => call(request, "submit_mockup", { text: "T", pictures, bubble: "b" });
        await show([]).catch((error) => errors.push(error.message));
        await show([{ file: "../README.md", caption: "c" }]).catch((error) => errors.push(error.message));
        await call(request, "ask_owner", { question: "No browser here. A list?", bubble: "b" });
        await finish().catch((error) => errors.push(error.message));
      } else await finish();
      return ok();
    })();
  };
  const { id } = world.add("Add a page [mockup]");
  await world.needs(id, "question");
  expect(errors).toEqual(["hasn't agreed", "wasn't called correctly", "just the name", "waiting for an answer"].map((part) => expect.stringContaining(part)));
  expect(world.card(id).mockup).toBeUndefined();
  answer(id, "Yes");
  await until("it is agreed", () => world.card(id).mockup);
  expect(world.card(id).mockup).toEqual({ text: "A list", pictures: [] });
  await until("somebody builds it", () => turnsOf("submit_work").length);
  expect(turnsOf("submit_work")[0]!.prompt).toContain("to\n\nA list\n\nThe result should");
});

test("a crash while a mock-up is made leaves nothing behind", async () => {
  await create();
  world.script = (request) => {
    if (!isTurn(request, "submit_mockup")) return undefined;
    request.onSession("mockup-session");
    return Promise.all([picture(request, "half.png"), writeFile(join(request.cwd, "half.html"), "x")]).then(() => untilAborted(request));
  };
  const { id } = world.add("Add a page [mockup]");
  const cwd = (await until("the turn has begun", () => turnsOf("submit_mockup")[0])).cwd;
  await until("it left something", () => existsSync(join(cwd, "half.html")) && existsSync(join(cwd, "compainy-pictures/half.png")));
  let left: string[] = [];
  world.script = (request) => {
    if (isTurn(request, "submit_mockup") && !left.length) left = readdirSync(request.cwd);
    return undefined;
  };
  await world.restart();
  await world.needs(id, "question");
  expect(turnsOf("submit_mockup")[1]!.resumeSessionId).toBe("mockup-session");
  expect(left.sort()).toEqual([".git", "README.md"]);
});

// ---- Pictures of finished work -------------------------------------------------

test("a hand-in replaces the pictures of the one before unless it has none, and pictures nobody named are dropped", async () => {
  await create();
  const errors: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_work")) return undefined;
    const turn = turnsOf("submit_work").length;
    return (async () => {
      expect(existsSync(join(request.cwd, "compainy-pictures"))).toBe(false);
      const submit = (pictures?: object[]) => call(request, "submit_work", { summary: "s", bubble: "b", pictures });
      await picture(request, "forgotten.png");
      await picture(request, "phone.png", turn + 10);
      if (turn === 1) {
        // Neither problem costs them their pictures.
        await submit([{ file: "phone.png", caption: "c" }]).catch((error) => errors.push(error.message));
        await writeFile(join(request.cwd, "one.txt"), "1");
        await submit([{ file: "fone.png", caption: "c" }]).catch((error) => errors.push(error.message));
        await submit([{ file: "phone.png", caption: "Phone" }]);
      } else {
        await writeFile(join(request.cwd, `${turn}.txt`), "x");
        await submit(turn === 2 ? [{ file: "phone.png", caption: "Phone again" }] : undefined);
      }
      return ok();
    })();
  };
  const { id } = world.add("Add a thing [fail-qa]");
  const task = () => world.store.task(id);
  await until("QA sent it back", () => turnsOf("submit_work").length === 2);
  expect(errors).toEqual([expect.stringContaining("Nothing has changed"), expect.stringContaining("There is no fone.png")]);
  await world.needs(id, "approval");
  expect(task()!.pictures).toMatchObject([{ caption: "Phone again", width: 12 }]);
  expect((await world.engine.diff(id)).patch).not.toContain("compainy-pictures");

  await world.engine.requestChanges(id, "More");
  await until("somebody is at it", () => world.card(id).needsYou === null);
  await world.needs(id, "approval");
  expect(task()!.pictures).toMatchObject([{ caption: "Phone again" }]);
});

// ---- Hiring and letting go -----------------------------------------------------

test("without a UI/UX Engineer nobody can ask for a mock-up or give them a card", async () => {
  await create();
  staff(false);
  const { id } = world.add("Add a page [mockup]");
  await world.needs(id, "approval");
  expect(jobs(id)).not.toContain("uiux.mockup");
  expect(turnsOf("submit_work")).toMatchObject([{ role: "senior_dev" }]);
  expect(Object.keys(turnsOf("pass_on")[0]!.tools[0]!.input)).toEqual(["guessed", "note", "after", "bubble"]);
  for (const { prompt } of world.requests) expect(prompt).not.toMatch(/uiux|mock-up/i);
});

test("letting them go while the PM reads the card leaves it to the developer", async () => {
  await create();
  world.script = (request) => {
    if (isTurn(request, "pass_on")) staff(false);
    return undefined;
  };
  const { id } = world.add("Add a page [mockup]");
  await world.needs(id, "approval");
  expect(jobs(id)).not.toContain("uiux.mockup");
  expect(turnsOf("submit_work")).toMatchObject([{ role: "senior_dev" }]);
});

test.each(["while they work on it", "while it waits for the owner"])("letting them go skips a mock-up %s", async (when) => {
  await create();
  let turn: RunRequest | undefined;
  world.script = (request) => {
    if (!isTurn(request, "submit_mockup")) return undefined;
    turn = request;
    if (when !== "while they work on it") return undefined;
    return writeFile(join(request.cwd, "left.html"), "x").then(() => untilAborted(request));
  };
  const { id } = world.add("Add a page [mockup]");
  if (when === "while they work on it") await until("they work", () => turn && existsSync(join(turn.cwd, "left.html")));
  else await world.needs(id, "question");
  expect(staff(false).away).toBe(true);
  expect(world.card(id).needsYou).toBeNull();
  const card = await world.needs(id, "approval");
  expect(world.store.cardJobs(id).find(({ kind }) => kind === "uiux.mockup")!.state).toBe("cancelled");
  expect(card.mockup).toBeUndefined();
  expect((await world.engine.diff(id)).patch).not.toMatch(/left\.html|mockup-scratch/);
});

test("they can't be let go while they build a card, and once it's finished the developer takes it over", async () => {
  await create();
  let hangs = true;
  world.script = (request) => (isTurn(request, "submit_mockup") ? call(request, "ask_owner", { question: "A list?", bubble: "b" }).then(() => ok()) : undefined);
  const { id } = world.add("Add a page [mockup]");
  await world.needs(id, "question");
  world.script = (request) => {
    if (isTurn(request, "submit_mockup")) return call(request, "finish_mockup", { agreed: "A list", bubble: "b" }).then(() => ok());
    return hangs && isTurn(request, "submit_work") ? untilAborted(request) : undefined;
  };
  answer(id, "Yes");
  const request = await until("they build it", () => turnsOf("submit_work")[0]);
  const { name } = world.agent("uiux");
  expect(() => staff(false)).toThrow(`${name} is still building card 1 ("Add a page [mockup]").`);
  expect(world.agent("uiux").away).toBeFalsy();
  expect(request.signal.aborted).toBe(false);
  hangs = false;
  await world.restart();
  await world.needs(id, "approval");
  expect(staff(false).away).toBe(true);
  await world.engine.requestChanges(id, "Bigger text");
  await until("somebody is at it", () => world.card(id).needsYou === null);
  await world.needs(id, "approval");
  expect(turnsOf("submit_work").at(-1)).toMatchObject({ role: "senior_dev", resumeSessionId: null });
});
