import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readdirSync } from "node:fs";
import { lstat, mkdir, readdir, rename, rm, symlink, utimes } from "node:fs/promises";
import { dirname, join } from "node:path";
import type { CleaningRule } from "../../shared/types.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import { call, ok, ownerGit, until, World } from "./testing.ts";
import { cleaning, cleanNow } from "./janitor.ts";

setDefaultTimeout(40_000);

const HOUR = 3_600_000;
const DAY = 24 * HOUR;
let world: World;
afterEach(() => world.destroy());

const here = (path: string) => join(world.repo, path);
const isThere = (path: string) => existsSync(here(path));
async function age(path: string): Promise<void> {
  const stat = await lstat(path);
  if (stat.isDirectory()) for (const name of await readdir(path)) await age(join(path, name));
  const at = new Date(Date.now() - 30 * DAY);
  await utimes(path, at, at);
}
async function build(name: string, bytes = 2_000_000) {
  await mkdir(here(name), { recursive: true });
  await Bun.write(join(here(name), "out.bin"), "x".repeat(bytes));
  await age(here(name));
}
const rule = (path: string, more: Partial<CleaningRule> = {}): CleaningRule => ({ path, keep: 0, days: 7, overGb: null, ...more });
const rules = (...cleaning: CleaningRule[]) => world.engine.updateCompany(world.company.id, { settings: { cleaning } });
async function create(...cleaning: CleaningRule[]) {
  world = await World.create();
  await Bun.write(here(".gitignore"), "target/\n");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Ignore builds");
  await rules(...(cleaning.length ? cleaning : [rule("target/old-*")]));
}
/** Moves the clock, and lets the engine look at it. */
const at = (time: number) => {
  world.now = time;
  world.engine.poke();
};
const four = () => new Date(world.now).setHours(4, 0, 0, 0);
const quietly = async () => {
  await Bun.sleep(50);
  await world.quiet();
};
const id = () => world.company.id;
const clean = () => cleanNow(world.engine, id());
const reports = () => world.store.recentMessages(id(), 500).filter(({ from }) => from === world.agent("janitor").id);
const errors = () => world.store.events(id(), 0, 100_000).flatMap(({ body }) => (body.type === "log" && body.level !== "info" ? [body.text] : []));
const trash = () => readdirSync(world.engine.repo(id()).worktreeRoot).filter((name) => name.startsWith("trash-"));
const untilAborted = (request: RunRequest) => new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));
/** Holds the repository lock until it's called, so that a round has looked around but thrown nothing away. */
function holdLock() {
  let release = () => {};
  void world.engine.repo(id()).lock(() => new Promise<void>((resolve) => (release = resolve)));
  return () => release();
}
const isCleaning = () => world.engine.isBusy(world.agent("janitor").id);

test("the Janitor cleans once a day from four, also when the Mac was asleep, and says what went", async () => {
  await create();
  await build("target/old-one");
  await build("target/new-one");
  at(four() - 1000);
  await quietly();
  expect(isThere("target/old-one")).toBe(true);

  at(four());
  await until("it's gone", () => !isThere("target/old-one"));
  await quietly();
  expect(isThere("target/new-one/out.bin")).toBe(true);
  expect(reports()).toMatchObject([{ to: "user", kind: "report", cardId: null, body: "Threw away 2 MB: `target/old-one`.", bubble: "All swept up!" }]);
  const activities = world.store.events(id(), 0, 10_000).flatMap(({ body }) => (body.type === "agent.activity" && body.agentId === world.agent("janitor").id ? [[body.activity.state, body.activity.detail]] : []));
  expect(activities).toEqual([["running", "Throwing away old builds"], ["idle", null]]);
  expect(world.requests).toHaveLength(0);
  expect(world.store.recentTurns(id(), 5)).toHaveLength(0);
  expect((await cleaning(world.engine, id())).last).toEqual({ at: four(), bytes: expect.any(Number) });
  await until("the trash is empty", () => !trash().length);

  await build("target/old-two");
  at(four() + 5 * HOUR);
  await world.restart();
  await quietly();
  expect(isThere("target/old-two")).toBe(true);

  // Off for days, and then on in the evening. A round with nothing to tell says nothing.
  await world.crash();
  world.now = four() + 3 * DAY + 16 * HOUR;
  await world.boot();
  await until("it's gone", () => !isThere("target/old-two"));
  await quietly();
  at(four() + DAY);
  await quietly();
  expect(world.store.get<{ at: number }>(`cleaned:${id()}`)!.at).toBe(four());
  expect(reports()).toHaveLength(2);
});

test("a card in progress holds the Janitor back, and they go later that day", async () => {
  await create();
  await build("target/old-one");
  world.script = untilAborted;
  const card = world.add("One");
  await until("the PM is at work", () => world.engine.isBusy(world.agent("pm").id));
  at(four());
  await Bun.sleep(80);
  expect(world.engine.status().queuedJobs).toBe(0);
  expect(await cleaning(world.engine, id())).toMatchObject({ blocked: `Card ${card.number} is in progress.`, going: [{ path: "target/old-one" }], last: null });
  await expect(clean()).rejects.toMatchObject({ status: 409, message: "Card 1 is in progress." });
  // A blocked round doesn't keep the engine busy with itself.
  let ticks = 0;
  const status = world.engine.status.bind(world.engine);
  world.engine.status = () => (ticks++, status());
  await Bun.sleep(100);
  expect(ticks).toBeLessThan(3);
  expect(isThere("target/old-one")).toBe(true);

  at(four() + 6 * HOUR);
  await world.engine.cancel(card.id);
  await until("it's gone", () => !isThere("target/old-one"));
});

test("a card that waits for approval doesn't, and keeps its worktree, but an answer about it does", async () => {
  await create();
  await rules(rule("target/old-*"));
  const card = await world.needs(world.add("One").id, "approval");
  await world.quiet();
  await build("target/old-one");
  const worktree = world.engine.cardPath(card);
  await Bun.write(join(worktree, "target/old-one/out.bin"), "x");
  await age(join(worktree, "target/old-one"));

  world.script = untilAborted;
  world.engine.sendMessage(card.id, { to: world.agent("senior_dev").id, body: "Why?" });
  await until("the Architect is at work", () => world.engine.isBusy(world.agent("senior_dev").id));
  at(four());
  await Bun.sleep(50);
  expect((await cleaning(world.engine, id())).blocked).toBe("Somebody is working on card 1.");
  expect(isThere("target/old-one")).toBe(true);
  world.script = (request) => (async () => (await call(request, "reply", { body: "So.", bubble: "So." }), ok()))();
  for (const run of world.engine.running.values()) run.abort.abort();
  await until("it's gone", () => !isThere("target/old-one"));
  await quietly();
  expect(existsSync(join(worktree, "target/old-one/out.bin"))).toBe(true);
  expect(world.card(card.id).column).toBe("approval");
});

test("at night they leave a paused company alone, but not when the owner asks", async () => {
  await create();
  await build("target/old-one");
  await world.engine.updateCompany(id(), { paused: true, settings: { dailyBudgetUsd: 0 } });
  at(four());
  await quietly();
  expect(isThere("target/old-one")).toBe(true);
  expect(await clean()).toMatchObject({ going: [], staying: [], blocked: null, last: { at: four() } });
  expect(isThere("target/old-one")).toBe(false);
});

test("cleaning before four doesn't replace the round at night", async () => {
  await create();
  at(four() - HOUR);
  await clean();
  await build("target/old-one");
  at(four());
  await until("it's gone", () => !isThere("target/old-one"));
});

test("two rounds never run at once, and nobody cleans where nobody has the job", async () => {
  await create();
  await build("target/old-one");
  const [first, second] = [clean(), clean()];
  await expect(second).rejects.toMatchObject({ status: 409, message: "The Janitor is cleaning already." });
  expect((await first).going).toEqual([]);
  expect(reports()).toHaveLength(1);

  await build("target/old-two");
  world.engine.staff(id(), { role: "janitor", hired: false });
  at(four());
  await quietly();
  await expect(clean()).rejects.toMatchObject({ status: 409, message: "Nobody has the job of Janitor here." });
  expect(isThere("target/old-two")).toBe(true);
});

test("letting the Janitor go stops a round that is still looking", async () => {
  await create();
  await build("target/old-one");
  const release = holdLock();
  const round = clean();
  await until("they're at it", isCleaning);
  await Bun.sleep(100);
  world.engine.staff(id(), { role: "janitor", hired: false });
  release();
  await expect(round).rejects.toMatchObject({ status: 409, message: "Nobody has the job of Janitor here. Nothing was thrown away." });
  expect(isThere("target/old-one")).toBe(true);
  expect(world.agent("janitor").activity.state).toBe("idle");
  expect([reports(), errors()]).toEqual([[], []]);
});

test("a card that starts while they are still looking stops the round, and it's made up for", async () => {
  await create();
  await build("target/old-one");
  const release = holdLock();
  at(four());
  await until("they're at it", isCleaning);
  await Bun.sleep(100);
  world.script = untilAborted;
  const card = world.add("One");
  await until("the PM has it", () => world.card(card.id).column === "pm_review");
  release();
  await until("they stopped", () => !isCleaning());
  await Bun.sleep(50);
  expect(isThere("target/old-one")).toBe(true);
  await world.engine.cancel(card.id);
  await until("it's gone", () => !isThere("target/old-one"));
  expect(errors()).toEqual([]);
});

test("what changes between looking and throwing away is noticed", async () => {
  const names = ["fine", "linked", "fresh", "tracked", "backed-up", "named", "off-list"];
  await create(...names.map((name) => rule(`target/old-${name}*`)));
  for (const name of names) await build(`target/old-${name}`);
  await build("target/folder/old-x");
  await rules(...names.map((name) => rule(`target/old-${name}*`)), rule("target/folder/*"));
  const release = holdLock();
  const round = clean();
  await Bun.sleep(150);
  await rules(...names.filter((name) => name !== "off-list").map((name) => rule(`target/old-${name}*`)), rule("target/folder/*"));
  await rename(here("target/old-linked"), join(world.root, "elsewhere"));
  await symlink(join(world.root, "elsewhere"), here("target/old-linked"));
  await rename(here("target/folder"), join(world.root, "folder"));
  await symlink(join(world.root, "folder"), here("target/folder"));
  await Bun.write(here("target/old-fresh/deep/new"), "x");
  await ownerGit(world.repo, "add", "--force", "target/old-tracked/out.bin");
  await Bun.write(here("target/old-backed-up/a/Backups/1"), "x");
  await age(here("target/old-backed-up"));
  await Bun.write(here("content.lock"), "old-named");
  await ownerGit(world.repo, "add", "content.lock");
  release();
  await round;
  expect(isThere("target/old-fine")).toBe(false);
  for (const name of names.slice(1)) expect([name, isThere(`target/old-${name}/out.bin`)]).toEqual([name, true]);
  expect(existsSync(join(world.root, "folder/old-x/out.bin"))).toBe(true);
  expect(reports()[0]!.body).toBe("Threw away 2 MB: `target/old-fine`.");
});

test("a deploy and a round never run at once", async () => {
  await create();
  await Bun.write(join(world.root, "deploy.sh"), 'echo x >> "$1/runs"; while [ -e "$1/slow" ]; do sleep 0.05; done; [ ! -e "$1/broken" ]\n');
  await world.engine.updateCompany(id(), { settings: { deployCommand: `sh '${world.root}/deploy.sh' '${world.root}'` } });
  await build("target/old-one");
  const card = await world.needs(world.add("One").id, "approval");
  await world.quiet();
  await Bun.write(join(world.root, "slow"), "");
  await Bun.write(join(world.root, "broken"), "");
  await world.engine.approve(card.id);
  await until("it deploys", () => existsSync(join(world.root, "runs")));
  at(four());
  await expect(clean()).rejects.toThrow("Card 1 is merged but not live yet.");
  await rm(join(world.root, "slow"));
  await world.needs(card.id, "failed");
  // The checkout may be in between.
  await Bun.sleep(50);
  await expect(clean()).rejects.toThrow("Card 1 is merged but not live yet.");
  expect(isThere("target/old-one")).toBe(true);

  // A round that is throwing things away holds up the deploy.
  await world.engine.updateCompany(id(), { settings: { deployCommand: "" } });
  await world.inColumn(card.id, "done");
  await until("it's gone", () => !isThere("target/old-one"));
  await world.quiet();
  await build("target/old-two");
  const repo = world.engine.repo(id());
  const throwAway = repo.throwAway.bind(repo);
  let runs = "";
  repo.throwAway = async (path) => {
    await world.engine.updateCompany(id(), { settings: { deployCommand: `sh '${world.root}/deploy.sh' '${world.root}'` } });
    world.store.updateCard(card.id, { column: "deploying" });
    await until("the deploy is due", () => world.engine.isDeploying(id()));
    await Bun.sleep(150);
    runs = await Bun.file(join(world.root, "runs")).text();
    await throwAway(path);
  };
  await rm(join(world.root, "broken"));
  await clean();
  expect(runs).toBe("x\n");
  expect(isThere("target/old-two")).toBe(false);
  await world.inColumn(card.id, "done");
  expect(await Bun.file(join(world.root, "runs")).text()).toBe("x\nx\n");
});

test("something big that's on no list is told once, in a message of its own or with the rest", async () => {
  await create();
  await build("target/huge", 520_000_000);
  await build("target/old-one");
  await age(here("target"));
  await clean();
  expect(reports().map(({ body }) => body)).toEqual(["Threw away 2 MB: `target/old-one`.\n\nBig, unchanged for two weeks or more, and not on my list: `target/huge` (520 MB). If it can go, add it to my list."]);
  expect((await clean()).found).toMatchObject([{ path: "target/huge" }]);
  expect(reports()).toHaveLength(1);
  await rename(here("target/huge"), here("target/vast"));
  await build("target/small");
  await clean();
  expect(reports()[1]).toMatchObject({ body: expect.stringMatching(/^Big, .*`target\/vast` \(520 MB\)/), bubble: "Does anybody still need this?" });
  expect(isThere("target/vast")).toBe(true);
});

test("what can't be moved is left and logged, and a round that fails is over for the day", async () => {
  await create();
  await build("target/old-one");
  await build("target/old-two");
  const repo = world.engine.repo(id());
  const throwAway = repo.throwAway.bind(repo);
  repo.throwAway = (path) => (path.endsWith("one") ? Promise.reject(new Error("EXDEV: cross-device link not permitted")) : throwAway(path));
  await clean();
  expect([isThere("target/old-one"), isThere("target/old-two")]).toEqual([true, false]);
  expect(errors()).toMatchObject([expect.stringContaining("couldn't throw away target/old-one. EXDEV")]);
  expect(reports()[0]!.body).toBe("Threw away 2 MB: `target/old-two`.");

  await rename(join(world.repo, ".git"), join(world.root, "git"));
  at(four());
  await until("it's logged", () => errors().length === 2);
  await Bun.sleep(100);
  expect(errors()).toHaveLength(2);
  expect(errors()[1]).toContain("couldn't clean.");
  await rename(join(world.root, "git"), join(world.repo, ".git"));
});

test("a stop in the middle leaves nothing half-done", async () => {
  await create();
  await build("target/old-one");
  await build("target/old-two");
  const repo = world.engine.repo(id());
  const throwAway = repo.throwAway.bind(repo);
  let stopping: Promise<void> | undefined;
  repo.throwAway = async (path) => {
    await throwAway(path);
    stopping = world.engine.stop();
  };
  at(four());
  await until("it stops", () => stopping);
  await stopping;
  expect([isThere("target/old-one"), isThere("target/old-two")].filter(Boolean)).toHaveLength(1);
  // As if the server had ended before it could empty the trash.
  await Bun.write(join(dirname(world.engine.cardPath({ ...world.company, companyId: id(), number: 1 } as never)), "trash-left/file"), "x");
  world.store.close();
  await world.boot();
  await until("the rest is gone", () => !isThere("target/old-one") && !isThere("target/old-two"));
  await until("the trash is empty", () => !trash().length);
  await quietly();
  expect(reports().map(({ body }) => body.slice(0, 15))).toEqual(["Threw away 2 MB", "Threw away 2 MB"]);
});

test("new companies get a Janitor who may throw nothing away, and who isn't part of the team's work", async () => {
  world = await World.create();
  expect(world.company.settings.cleaning).toEqual([]);
  const janitor = world.agent("janitor");
  await Bun.write(here(".git/info/exclude"), "target/\n");
  await build("target/old-one");
  await clean();
  expect(isThere("target/old-one")).toBe(true);
  const card = await world.needs(world.add("One").id, "approval");
  world.engine.tell(id(), "How is it going?");
  await until("the PM hears it", () => world.requests.some(({ prompt }) => prompt.includes("How is it going?")));
  for (const { systemPrompt, prompt } of world.requests) expect(`${systemPrompt}${prompt}`).not.toContain("Janitor");
  for (const tell of [() => world.engine.tell(id(), "Hi", janitor.id), () => world.engine.sendMessage(card.id, { to: janitor.id, body: "Hi" })]) expect(tell).toThrow("You can write to the Project Manager");
  // Companies from before there was one.
  const { cleaning: _none, ...settings } = world.engine.company(id()).settings;
  world.store.putCompany({ ...world.engine.company(id()), settings });
  expect(await clean()).toMatchObject({ going: [], blocked: null });
});
