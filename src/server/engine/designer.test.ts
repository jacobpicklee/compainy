import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { DESIGNER } from "../../shared/types.ts";
import { EXAMPLE_THEME } from "../example-theme.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import type { EngineOptions } from "./index.ts";
import { call, makeRepo, ok, ownerGit, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async (options?: Partial<EngineOptions>) => (world = await World.create(options));

const company = () => world.engine.company(world.company.id);
const decorate = (wish?: string) => world.engine.decorate(world.company.id, { wish });
const settings = (patch: object) => world.engine.updateCompany(world.company.id, { settings: patch });
const designs = () => world.requests.filter(({ role }) => role === DESIGNER);
const turns = () => world.store.recentTurns(world.company.id, 50).filter(({ agentId }) => agentId === DESIGNER);
const decorated = () => until(`the office is decorated; it is ${JSON.stringify(company().decorating)}`, () => company().theme && !company().decorating);
const failed = () => until("the designer gave up", () => company().decorating?.state === "failed" && company().decorating!.error);
const folder = () => join(world.home, "worktrees", world.company.id, "decorating");
const untilAborted = (request: RunRequest) =>
  new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));
const onlyDesigner = (play: (request: RunRequest) => Promise<RunResult> | undefined) => {
  world.script = (request) => (request.role === DESIGNER ? play(request) : undefined);
};

test("a designer reads the project in a folder of its own and hands in a theme", async () => {
  await create();
  let seen = false;
  onlyDesigner((request) => {
    seen = existsSync(join(request.cwd, "README.md"));
    return undefined;
  });
  expect(decorate("Something with plants").decorating).toEqual({ state: "queued", error: null });
  expect(() => decorate()).toThrow("on the way to this office");
  await until("it's at work", () => company().decorating?.state === "working");
  expect(() => decorate()).toThrow("already working on this office");
  await decorated();
  await world.quiet();
  expect(company().theme).toEqual(EXAMPLE_THEME);
  expect(seen).toBe(true);
  expect(designs()[0]).toMatchObject({ model: "claude-opus-5-5", effort: "medium", access: "read", cwd: folder() });
  expect(designs()[0]!.prompt).toContain("Something with plants");
  expect(designs()[0]!.tools.map(({ name }) => name)).toEqual(["submit_theme"]);

  // Its usage counts, though it has no card and isn't on the team.
  expect(turns()).toMatchObject([{ job: "decorate", cardId: null, outcome: "completed" }]);
  expect(world.engine.snapshot(world.company.id)).toMatchObject({ todayUsd: 0.01, agents: { length: 10 } });
  expect(existsSync(folder())).toBe(false);
  expect((await ownerGit(world.repo, "worktree", "list")).split("\n")).toHaveLength(1);
  const states = world.store.events(world.company.id, 0, 1000).flatMap(({ body }) => (body.type === "company.updated" ? [body.company.decorating?.state] : []));
  expect(states).toEqual([undefined, "queued", "working", undefined]);
});

test("new companies get a designer once, unless there is nothing to read", async () => {
  await create({ decorateNew: true });
  expect(world.company.decorating?.state).toBe("queued");
  await decorated();
  await world.restart();
  const empty = await world.engine.createCompany({ name: "Empty", repoPath: join(world.root, "empty"), createRepo: true });
  expect(empty.decorating).toBeUndefined();
  await Bun.sleep(50);
  expect(designs()).toHaveLength(1);
});

test("a theme with mistakes comes back with what to fix, and good drawings needn't be sent again", async () => {
  await create();
  let refusal = "";
  const [first, second, ...rest] = EXAMPLE_THEME.props;
  const frames = second!.frames.map((rows) => rows.with(6, rows[6]!.slice(1)));
  onlyDesigner((request) =>
    (async () => {
      await call(request, "submit_theme", { ...EXAMPLE_THEME, props: [first, { ...second, frames }, ...rest] }).catch((error) => (refusal = error.message));
      expect(company()).toMatchObject({ decorating: { state: "working" } });
      expect(company().theme).toBeUndefined();
      const names = (props: { name: string }[]) => props.map(({ name }) => ({ name }));
      await call(request, "submit_theme", { ...EXAMPLE_THEME, props: [{ name: first!.name }, second, ...names(rest)], christmas: names(EXAMPLE_THEME.christmas) });
      await expect(call(request, "submit_theme", { ...EXAMPLE_THEME })).rejects.toThrow("already handed in");
      return ok();
    })(),
  );
  decorate();
  await decorated();
  expect(refusal).toContain('Prop 2 ("Well-loved garden tools"), frame 1, row 7 has 31 characters instead of 32 (1 too few)');
  expect(refusal.match(/^- /gm)).toHaveLength(1);
  expect(company().theme).toEqual(EXAMPLE_THEME);
});

test("a wish can change one thing and keep the drawings there are", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { theme: EXAMPLE_THEME });
  const names = (props: { name: string }[]) => props.map(({ name }) => ({ name }));
  onlyDesigner((request) =>
    call(request, "submit_theme", { ...EXAMPLE_THEME, outside: "sea", props: names(EXAMPLE_THEME.props), christmas: names(EXAMPLE_THEME.christmas) }).then(() => ok()),
  );
  decorate("Put it by the sea");
  await until("it's by the sea", () => company().theme?.outside === "sea");
  expect(company().theme).toEqual({ ...EXAMPLE_THEME, outside: "sea" });
});

test("two bad turns end with a plain sentence, the old theme stays, and the owner can ask again", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { theme: EXAMPLE_THEME });
  decorate("[error]");
  expect(await failed()).toContain("fell off the ladder");
  expect(company().theme).toEqual(EXAMPLE_THEME);
  expect(turns().map(({ outcome }) => outcome)).toEqual(["error", "error"]);
  await world.quiet();
  expect(existsSync(folder())).toBe(false);
  // Cards go on as ever.
  await world.needs(world.add("Add a thing").id, "approval");

  expect(decorate().decorating).toEqual({ state: "queued", error: null });
  await until("it worked this time", () => company().decorating === null);
  decorate("[error]");
  await failed();
  expect((await world.engine.updateCompany(world.company.id, { theme: null })).decorating).toBeNull();
  expect(company().theme).toBeNull();
});

test("a designer that forgets to hand in is reminded in the same session, once", async () => {
  await create();
  onlyDesigner((request) => {
    request.onSession("s1");
    return Promise.resolve(ok());
  });
  decorate();
  expect(await failed()).toBe("The designer tried twice and didn't hand in a theme.");
  expect(designs().map(({ resumeSessionId }) => resumeSessionId)).toEqual([null, "s1"]);
  expect(designs()[1]!.prompt).toStartWith("Your turn ended without a theme.");
});

test("a turn cut off by a restart runs again, and one that had just finished doesn't", async () => {
  await create();
  let hang = true;
  onlyDesigner((request) => {
    if (!hang) return;
    hang = false;
    request.onSession("s1");
    return untilAborted(request);
  });
  decorate("Keep me");
  await until("it's at work", () => !hang);
  await world.restart();
  await decorated();
  expect(designs()[1]).toMatchObject({ resumeSessionId: "s1" });
  expect(designs()[1]!.prompt).toContain("Keep me");
  expect(turns().map(({ outcome }) => outcome)).toEqual(["aborted", "completed"]);

  onlyDesigner((request) => call(request, "submit_theme", { ...EXAMPLE_THEME, outside: "sea" }).then(() => untilAborted(request)));
  decorate();
  await until("the new look is up", () => company().theme?.outside === "sea");
  await world.restart();
  await Bun.sleep(50);
  expect(designs()).toHaveLength(3);
  expect(company().decorating).toBeNull();
  expect(existsSync(folder())).toBe(false);
});

test("the budget, plan limits and a full house hold the designer back; a pause only when nobody asked", async () => {
  await create();
  const waits = async () => {
    await Bun.sleep(50);
    expect(company().decorating?.state).toBe("queued");
    expect(designs()).toHaveLength(0);
  };
  await settings({ dailyBudgetUsd: 0 });
  decorate();
  expect(world.engine.status().queuedJobs).toBe(1);
  await waits();

  // Work is paused by a plan limit that the PM's turn runs into.
  world.script = (request) => {
    if (request.role !== "pm") return;
    request.onUsageLimit({ type: "seven_day", utilization: 0.85, resetsAt: Date.now() + 60_000, rejected: false, usingOverage: false });
    return untilAborted(request);
  };
  world.engine.updateSettings({ maxConcurrentTurns: 1 });
  const card = world.add("Add a thing");
  await settings({ dailyBudgetUsd: 25 });
  await until("the limit is known", () => world.engine.status().usagePause);
  await waits();
  // The limit is lifted, but the PM has the only place.
  world.engine.updateSettings({ usagePauseAt: 0.9 });
  await waits();
  await world.engine.updateCompany(world.company.id, { paused: true });
  await world.engine.cancel(card.id);
  await decorated(); // paused, but the owner asked
});

test("a designer nobody asked for waits while the company is paused", async () => {
  await create({ decorateNew: true });
  await decorated();
  world.script = (request) => untilAborted(request);
  const other = await world.engine.createCompany({ name: "Other", repoPath: await makeRepo(join(world.root, "other")) });
  // Keeps the one place for designers taken until the third company is paused.
  await until("the second office is being done", () => world.engine.company(other.id).decorating?.state === "working");
  const third = await world.engine.createCompany({ name: "Third", repoPath: await makeRepo(join(world.root, "third")) });
  await world.engine.updateCompany(third.id, { paused: true });
  world.script = () => undefined;
  for (const run of world.engine.running.values()) run.abort.abort();
  await until("the second office is done", () => world.engine.company(other.id).theme);
  await Bun.sleep(50);
  expect(world.engine.company(third.id).decorating?.state).toBe("queued");
  await world.engine.updateCompany(third.id, { paused: false });
  await until("the third office is done", () => world.engine.company(third.id).theme);
});

test("a usage limit in the middle isn't a failure", async () => {
  await create();
  let limited = 0;
  onlyDesigner((request) => {
    if (limited++ > 1) return;
    request.onSession("s1");
    request.onUsageLimit({ type: "five_hour", utilization: 1, resetsAt: Date.now() + 200, rejected: true, usingOverage: false });
    return Promise.resolve(ok("rate_limited"));
  });
  decorate();
  await decorated();
  expect(turns().map(({ outcome }) => outcome)).toEqual(["rate_limited", "rate_limited", "completed"]);
});
