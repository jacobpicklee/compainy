import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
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
  await world.engine.updateCompany(world.company.id, { paused: true });
  await world.restart();
  expect(world.card(id)).toMatchObject({ column: "qa", checking: false });
  await world.engine.updateCompany(world.company.id, { paused: false });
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

// ---- Once more before the merge ----------------------------------------------

/** Two cards that are finished, each checked without the other. */
async function finishTwo(settings = {}) {
  await create();
  await world.engine.updateCompany(world.company.id, { settings });
  const ids = [world.add("One").id, world.add("Two").id] as const;
  await Promise.all(ids.map((id) => world.needs(id, "approval")));
  world.commands.length = 0;
  return ids;
}
const works = async (cwd: string) => (await readdir(join(cwd, "fake-work"))).length;

test("a card approved after another was merged is checked together with it, and then merged by itself", async () => {
  const [one, two] = await finishTwo();
  const alone = await works(join(world.home, "worktrees", world.company.id, "card-2"));
  expect((await world.engine.approve(one)).column).toBe("done");
  expect(world.commands).toHaveLength(0);

  let together = 0;
  world.command = async ({ cwd }) => {
    expect(world.card(two)).toMatchObject({ column: "qa", merging: true, checking: true, needsYou: null });
    together = await works(cwd);
    return passed;
  };
  const turns = world.requests.length;
  expect(await world.engine.approve(two)).toMatchObject({ column: "qa", merging: true });
  expect(await world.inColumn(two, "done")).toMatchObject({ merging: false, checking: false });
  expect(together).toBeGreaterThan(alone);
  expect(world.commands).toHaveLength(1);
  // Nobody has to look again, and the card's own changes are all it shows.
  expect(world.requests).toHaveLength(turns);
  expect((await world.engine.diff(two)).patch.match(/^diff /gm)).toHaveLength(alone);
});

test("cards that work alone and break together go back, and only the difference is read again", async () => {
  const [one, two] = await finishTwo();
  await world.engine.approve(one);
  world.command = async () => (world.commands.length === 1 ? failed : passed);
  world.requests.length = 0;
  await world.engine.approve(two);
  await until("it went back", () => world.card(two).column === "in_progress");
  expect(world.card(two).merging).toBe(false);
  await world.needs(two, "approval");
  expect(fixes()[0]!.prompt).toContain("Then newer work reached main, and with both together the check fails.");
  expect(turnsWith("submit_review").map(({ role }) => role)).toEqual(["reviewer"]);
  expect((await world.engine.approve(two)).column).toBe("done");
});

test("a deploy ends before the next approved card is checked, and each is checked with those before it", async () => {
  await create();
  const go = join(world.root, "go");
  const ids = [world.add("One").id, world.add("Two").id, world.add("Three").id];
  await Promise.all(ids.map((id) => world.needs(id, "approval")));
  await world.engine.updateCompany(world.company.id, { settings: { deployCommand: `while [ ! -e "${go}" ]; do sleep 0.02; done` } });
  // Main moves without a card, so nothing is being deployed when the first three are approved.
  await ownerGit(world.repo, "commit", "--quiet", "--allow-empty", "-m", "Mine");
  world.commands.length = 0;
  let running = 0;
  const seen: number[] = [];
  const all = Promise.withResolvers<void>();
  world.command = async ({ cwd }) => {
    expect(++running).toBe(1);
    expect(world.engine.isDeploying(world.company.id)).toBe(false);
    seen.push(await works(cwd));
    await all.promise;
    running--;
    return passed;
  };
  for (const id of ids) expect((await world.engine.approve(id)).column).toBe("qa");
  all.resolve();
  await world.inColumn(ids[0]!, "deploying");
  await Bun.sleep(100);
  expect(world.commands).toHaveLength(1);
  await writeFile(go, "");
  await Promise.all(ids.map((id) => world.inColumn(id, "done")));
  expect(world.commands).toHaveLength(3);
  expect(seen).toEqual(seen.toSorted((a, b) => a - b));
  expect(new Set(seen).size).toBe(3);
});

test("uncommitted changes of the owner are said at once, or bring the card back if they come later", async () => {
  const [one, two] = await finishTwo();
  await world.engine.approve(one);
  await writeFile(join(world.repo, "README.md"), "# Mine\n");
  await expect(world.engine.approve(two)).rejects.toThrow("uncommitted changes");
  expect(world.card(two).column).toBe("approval");
  await ownerGit(world.repo, "checkout", "--quiet", "README.md");

  world.command = async () => (await writeFile(join(world.repo, "README.md"), "# Mine\n"), passed);
  await world.engine.approve(two);
  const { needsYou } = await world.needs(two, "approval");
  expect(needsYou!.text).toStartWith("The work is finished, but couldn't be merged by itself. You have uncommitted changes");
  await ownerGit(world.repo, "checkout", "--quiet", "README.md");
  // It passed with everything that is on main, so it isn't needed again.
  expect((await world.engine.approve(two)).column).toBe("done");
  expect(world.commands).toHaveLength(1);
});

test("a restart or a pause before the merge changes nothing about it", async () => {
  const [one, two] = await finishTwo();
  await world.engine.approve(one);
  world.command = untilAborted;
  await world.engine.approve(two);
  await until("it runs", () => world.commands.length === 1);
  await world.engine.updateCompany(world.company.id, { paused: true });
  world.command = async () => passed;
  await world.restart();
  await world.inColumn(two, "done");
  expect(world.commands).toHaveLength(2);
});

test("without the owner's approval nothing is merged once they have turned autoMerge off", async () => {
  await create();
  const change = (settings: object) => world.engine.updateCompany(world.company.id, { settings });
  await change({ autoMerge: true });
  const deployed = join(world.root, "deployed");
  const finish = (title: string, last: () => Promise<CommandResult>) => {
    const { id } = world.add(title);
    world.command = async () => {
      if (world.card(id).merging) return last();
      await ownerGit(world.repo, "commit", "--quiet", "--allow-empty", "-m", "Mine");
      return passed;
    };
    return id;
  };
  const one = finish("One", async () => {
    await change({ autoMerge: false, deployCommand: `touch "${deployed}"` });
    return passed;
  });
  expect(await world.needs(one, "approval")).toMatchObject({ column: "approval", merging: false });
  expect(existsSync(deployed)).toBe(false);
  await world.engine.approve(one);
  await world.inColumn(one, "done");
  expect(existsSync(deployed)).toBe(true);

  // The same for one that was held up at the time.
  await change({ autoMerge: true, deployCommand: "" });
  const two = finish("Two", async () => ({ outcome: "error", output: "No sandbox." }));
  await world.needs(two, "failed");
  await change({ autoMerge: false });
  world.command = async () => passed;
  world.engine.retry(two);
  await world.needs(two, "approval");
});

test("a card that is just being merged can't be sent back any more", async () => {
  const [one] = await finishTwo();
  const approved = world.engine.approve(one);
  await expect(world.engine.requestChanges(one, "Make it blue")).rejects.toThrow("once the card is waiting for approval");
  expect((await approved).column).toBe("done");
  expect(world.store.cardJobs(one).every(({ state }) => state === "done")).toBe(true);
});

test("a merge that a crash kept from being written down isn't done twice", async () => {
  const [one, two] = await finishTwo();
  await world.engine.approve(one);
  const repo = world.engine.repo(world.company.id);
  const merge = repo.merge.bind(repo);
  let stopped: Promise<void> | undefined;
  repo.merge = async (target, ...rest) => {
    const result = await merge(target, ...rest);
    if (target !== "main" || result.status !== "merged") return result;
    stopped = world.engine.stop();
    throw new Error("The power is gone.");
  };
  await world.engine.approve(two);
  await until("it's merged", () => stopped);
  await stopped;
  world.store.close();
  const main = () => ownerGit(world.repo, "rev-parse", "main");
  const before = await main();
  expect(world.commands).toHaveLength(1);
  await world.boot();
  expect(await world.inColumn(two, "done")).toMatchObject({ merging: false });
  await world.quiet();
  expect(await main()).toBe(before);
  expect(world.commands).toHaveLength(1);
  expect(world.card(two).checking).toBe(false);
  expect((await world.engine.diff(two)).patch).toContain("card-2.txt");
});

test("what the owner commits in the last moment is checked too", async () => {
  const [one, two] = await finishTwo();
  await world.engine.approve(one);
  const repo = world.engine.repo(world.company.id);
  const merge = repo.merge.bind(repo);
  let commits = 0;
  repo.merge = async (target, ...rest) => {
    if (target === "main" && world.commands.length === 1 && !commits++) await ownerGit(world.repo, "commit", "--quiet", "--allow-empty", "-m", "Mine");
    return merge(target, ...rest);
  };
  await world.engine.approve(two);
  await world.inColumn(two, "done");
  expect(commits).toBe(1);
  expect(world.commands).toHaveLength(2);
});

test("autoMerge checks once more too when main has moved", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { autoMerge: true } });
  const ids = [world.add("One").id, world.add("Two").id, world.add("Three").id];
  const heads = new Set<string>();
  world.command = async ({ cwd }) => {
    heads.add(await ownerGit(cwd, "merge-base", "HEAD", "main"));
    return passed;
  };
  await Promise.all(ids.map((id) => world.inColumn(id, "done")));
  // Whatever was merged had been checked with everything that was merged before it.
  const merges = (await ownerGit(world.repo, "log", "--first-parent", "--merges", "--format=%P", "main")).split("\n");
  expect(merges).toHaveLength(3);
  for (const parents of merges) expect(heads).toContain(parents.split(" ")[0]!);
});
