import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readFile, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { join } from "node:path";
import type { CommandRequest, CommandResult, RunRequest } from "../runner/types.ts";
import { ownerGit, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const CHECK = "scripts/check.sh --all";
const create = async () => {
  world = await World.create();
  await world.engine.updateCompany(world.company.id, { settings: { checkCommand: CHECK } });
};

const passed: CommandResult = { outcome: "passed", output: "" };
const failed: CommandResult = { outcome: "failed", output: "```\n\u001b[31mexpected 2, got 3\u001b[0m" };
const turnsWith = (tool: string) => world.requests.filter((request: RunRequest) => request.tools.some(({ name }) => name === tool));
const fixes = () => world.requests.filter(({ prompt }) => prompt.includes("## What the check printed"));
const untilAborted = ({ signal }: CommandRequest) =>
  new Promise<CommandResult>((resolve) => signal.addEventListener("abort", () => resolve({ outcome: "aborted", output: "" })));

test("the check runs before anybody looks at the work, and what it leaves behind is gone", async () => {
  await create();
  world.command = async ({ cwd }) => {
    expect(world.card(id).checking).toBe(true);
    expect(turnsWith("submit_review")).toHaveLength(0);
    expect(existsSync(join(cwd, "fake-work"))).toBe(true);
    await writeFile(join(cwd, "coverage.txt"), "87%");
    return passed;
  };
  const { id } = world.add("Add a thing");
  expect((await world.needs(id, "approval")).checking).toBe(false);
  expect(world.commands.map(({ command }) => command)).toEqual([CHECK]);
  expect((await world.engine.diff(id)).patch).not.toContain("coverage.txt");

  for (const { prompt } of turnsWith("submit_review")) expect(prompt).toContain(`The server ran \`${CHECK}\` on this work, and it passed.`);
  expect(world.card(id).report).toContain("The project's own check passed.");
  expect(turnsWith("submit_work")[0]!.systemPrompt).toContain(`the server runs \`${CHECK}\``);
});

test("without a check command nothing runs, and nobody is told about one", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { checkCommand: "" } });
  await world.needs(world.add("Add a thing").id, "approval");
  expect(world.commands).toHaveLength(0);
  for (const { systemPrompt, prompt } of world.requests) expect(systemPrompt + prompt).not.toMatch(/the server r[ua]ns? `/i);
});

test("a check that fails goes back to the developer, and runs again", async () => {
  await create();
  world.command = async () => (world.commands.length === 1 ? failed : passed);
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(world.commands).toHaveLength(2);
  // Nobody looked at work that didn't pass.
  expect(turnsWith("submit_review")).toHaveLength(2);
  expect(fixes()).toHaveLength(1);
  expect(fixes()[0]).toMatchObject({ role: "senior_dev" });
  // Output with a fence in it stays inside its own.
  expect(fixes()[0]!.prompt).toContain("````\n```\nexpected 2, got 3\n````");
});

test("a check that keeps failing comes to the owner, through a restart, and trying again starts over", async () => {
  await create();
  world.command = async () => failed;
  const { id } = world.add("Add a thing");
  const card = await world.needs(id, "failed");
  const { text } = card.needsYou!;
  expect(text).toStartWith("The check still fails after 2 tries to fix it.");
  expect(text).toContain('"expected 2, got 3"');
  expect(await readFile(text.split("more of it is in ")[1]!.replace(/^~/, homedir()), "utf8")).toBe("```\nexpected 2, got 3\n");
  expect(world.commands).toHaveLength(3);
  expect(turnsWith("submit_review")).toHaveLength(0);

  await world.restart();
  await Bun.sleep(100);
  expect(world.commands).toHaveLength(3);
  world.command = async () => (world.commands.length === 4 ? failed : passed);
  expect(world.engine.retry(id).needsYou).toBeNull();
  await world.needs(id, "approval");
  expect(fixes()).toHaveLength(3);
});

test("a check cut short by a restart runs again, and cancelling the card stops it", async () => {
  await create();
  world.command = untilAborted;
  const { id } = world.add("Add a thing");
  await until("it runs", () => world.commands.length === 1);
  await world.restart();
  await until("it runs again", () => world.commands.length === 2);
  expect((await world.engine.cancel(id)).column).toBe("cancelled");
  await world.quiet();
  expect(world.commands[1]!.signal.aborted).toBe(true);
  expect(world.card(id)).toMatchObject({ checking: false, needsYou: null });
  expect(await ownerGit(world.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toBe("main");
});

test("a check that can't run comes to the owner at once, and goes away with the command", async () => {
  await create();
  world.command = async () => ({ outcome: "error", output: "The macOS sandbox can't start." });
  const { id } = world.add("Add a thing");
  expect((await world.needs(id, "failed")).needsYou!.text).toBe("The check couldn't be run. The macOS sandbox can't start.");
  expect(fixes()).toHaveLength(0);
  await world.engine.updateCompany(world.company.id, { settings: { checkCommand: "" } });
  await world.needs(id, "approval");
});

test("a paused company starts no check, and a changed command replaces the one that runs", async () => {
  await create();
  const first = Promise.withResolvers<CommandResult>();
  world.command = ({ command }) => (command === CHECK ? first.promise : Promise.resolve(passed));
  const { id } = world.add("Add a thing");
  await until("it runs", () => world.commands.length === 1);
  await world.engine.updateCompany(world.company.id, { paused: true, settings: { checkCommand: "make check" } });
  first.resolve(failed);
  await until("the first is over", () => world.card(id).checking === false);
  await Bun.sleep(100);
  expect(world.commands).toHaveLength(1);
  await world.engine.updateCompany(world.company.id, { paused: false });
  await world.needs(id, "approval");
  expect(world.commands.map(({ command }) => command)).toEqual([CHECK, "make check"]);
  expect(fixes()).toHaveLength(0);
});

test("the check runs again after a fix, and has to pass on what a conflict was sorted out to", async () => {
  await create();
  world.command = async () => passed;
  const { id } = world.add("Add a thing [fail-qa] [conflict]");
  await world.needs(id, "approval");
  expect(world.commands).toHaveLength(2);
  await Bun.write(join(world.repo, "fake-work/shared.txt"), "Mine\n");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Mine");
  await world.engine.approve(id);
  await world.needs(id, "approval");
  expect(world.commands).toHaveLength(3);
});
