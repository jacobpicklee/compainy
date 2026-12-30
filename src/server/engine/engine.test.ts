import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { mkdir, readFile, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { call, ok, ownerGit, until, World } from "./testing.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import type { EngineOptions } from "./index.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async (options?: Partial<EngineOptions>) => (world = await World.create(options));

const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const branches = () => ownerGit(world.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads");
const untilAborted = (request: RunRequest) =>
  new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));
/** What a developer does at the least. */
const handIn = async (request: RunRequest, name = "x.txt") => {
  await writeFile(join(request.cwd, name), `${crypto.randomUUID()}\n`);
  await call(request, "submit_work", { summary: "s", bubble: "b" });
  return ok();
};

// ---- The whole way ---------------------------------------------------------

test("a card goes from the inbox to the owner's main branch, and nothing is left behind", async () => {
  await create();
  const { id } = world.add("Add a thing");
  const waiting = await world.needs(id, "approval");
  expect(waiting.column).toBe("approval");
  expect(waiting.report).toContain("Add a thing");
  expect(existsSync(join(world.repo, "fake-work"))).toBe(false);
  expect((await world.engine.diff(id)).patch).toContain("fake-work/");

  expect(world.store.tasks(id)).toMatchObject([{ title: "Add a thing", number: 1, status: "merged" }]);
  expect((await world.engine.approve(id)).column).toBe("done");
  await world.quiet();

  // The owner was on main with a clean checkout, so the work is there now.
  expect(existsSync(join(world.repo, "fake-work"))).toBe(true);
  expect(existsSync(join(world.repo, "reviewer-scratch.txt"))).toBe(false);
  expect(await ownerGit(world.repo, "status", "--porcelain")).toBe("");
  expect(await branches()).toBe("main");
  expect((await ownerGit(world.repo, "worktree", "list")).split("\n")).toHaveLength(1);
  expect((await world.engine.diff(id)).patch).toContain("fake-work/");

  const turns = world.store.recentTurns(world.company.id, 50).map((turn) => turn.job);
  expect(turns.slice(0, 2)).toEqual(["pm.review", "dev.work"]);
  expect(turns.slice(2).sort()).toEqual(["qa.test", "reviewer.review"]);
  // The log alone is enough to rebuild the card.
  const events = world.store.events(world.company.id, 0, 10_000);
  const last = events.map((event) => event.body).filter((body) => body.type === "card.updated").at(-1);
  expect(last).toMatchObject({ card: world.card(id) });
});

test("autoMerge finishes without the owner, but a dirty checkout still brings it to them", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { autoMerge: true } });
  await world.inColumn(world.add("One").id, "done");

  await writeFile(join(world.repo, "README.md"), "# Half an idea\n");
  const card = await world.needs(world.add("Two").id, "approval");
  expect(card.needsYou!.text).toContain("uncommitted changes");
  expect(await readFile(join(world.repo, "README.md"), "utf8")).toBe("# Half an idea\n");
});

test("a card that conflicts while it merges by itself is sorted out, its merge read, and then merged", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { autoMerge: true } });
  let hasMoved = false;
  world.script = (request) => {
    if (request.role !== "qa" || hasMoved) return;
    hasMoved = true;
    return ownersOwnLine().then(() => call(request, "submit_review", { findings: [], looked: "l", bubble: "b" })).then(() => ok());
  };
  const { id } = world.add("Add a thing [conflict]");
  await world.inColumn(id, "done");
  expect(world.store.task(id)!.verdicts!.map(({ role, onlyMerge }) => `${role} ${onlyMerge ?? false}`).sort()).toEqual(["qa false", "reviewer false", "reviewer true"]);
  const text = await readFile(join(world.repo, "fake-work/shared.txt"), "utf8");
  expect(text).toContain("The owner's own line");
  expect(text).toContain("Add a thing: card 1");
});

/** A company whose deploy copies the files in its checkout, unless `broken` is there. Not .git, where the server may be tidying up. */
async function createDeploying(options?: Partial<EngineOptions>) {
  await create(options);
  await writeFile(
    join(world.root, "deploy.sh"),
    `echo x >> "$1/runs"; if [ -e "$1/broken" ]; then echo "Warming up"; printf '\\033[31mThe oven is cold.\\033[0m\\n'; exit 3; fi; if grep -rq "$(cat "$1/bug" 2>/dev/null || echo no-such-bug)" fake-work; then echo "app: the page is blank"; exit 65; fi; while [ -e "$1/slow" ]; do sleep 0.05; done; rm -rf "$1/live"; mkdir "$1/live"; cp -R ./* "$1/live"\n`,
  );
  await world.engine.updateCompany(world.company.id, { settings: { deployCommand: `sh '${world.root}/deploy.sh' '${world.root}'` } });
}
const at = (name: string) => join(world.root, name);
const deploysRun = async () => (existsSync(at("runs")) ? (await readFile(at("runs"), "utf8")).length / 2 : 0);

test("with a deploy command, approving puts the card live before it's done", async () => {
  await createDeploying();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(existsSync(at("live"))).toBe(false);
  expect((await world.engine.approve(id)).column).toBe("deploying");
  expect(await world.inColumn(id, "done")).toMatchObject({ deployed: true, needsYou: null });
  expect(existsSync(at("live/fake-work"))).toBe(true);
  expect(await deploysRun()).toBe(1);
  await world.quiet();
  expect(await branches()).toBe("main");
});

test("a deploy that fails comes to the owner with its last line, through a restart, and can be tried again", async () => {
  await createDeploying();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  await writeFile(at("broken"), "");
  await world.engine.approve(id);
  const card = await world.needs(id, "failed");
  expect(card.column).toBe("deploying");
  expect(card.needsYou!.text).toStartWith("It's merged, but deploying it didn't work. The oven is cold.\n");
  const log = card.needsYou!.text.match(/output is in (.*)$/)![1]!;
  expect(await readFile(log, "utf8")).toContain("Warming up");
  expect((await world.engine.diff(id)).patch).toContain("fake-work/");
  await expect(world.engine.cancel(id)).rejects.toThrow("merged already");

  // It waits for the owner, not for the next start.
  await world.restart();
  await Bun.sleep(100);
  expect(await deploysRun()).toBe(1);
  await rm(at("broken"));
  expect(world.engine.retry(id).needsYou).toBeNull();
  expect(await world.inColumn(id, "done")).toMatchObject({ deployed: true });
  expect(() => world.engine.retry(id)).toThrow("Nothing on this card has failed");
});

/** A deploy finds `bug` in the merged code, and the developer's fix, once `mayFix`, takes it out. */
async function breakDeploy() {
  await createDeploying();
  await writeFile(at("bug"), "BUG");
  let mayFix = () => {};
  const fixed = new Promise<void>((resolve) => (mayFix = resolve));
  const isFix = ({ prompt }: RunRequest) => prompt.includes("## What the deploy printed");
  world.script = (request) => {
    if (!request.tools.some(({ name }) => name === "submit_work") || !(isFix(request) || request.prompt.includes("Break it"))) return;
    return (async () => {
      const file = join(request.cwd, "fake-work/page.txt");
      if (isFix(request)) {
        await Promise.race([fixed, new Promise((resolve) => request.signal.addEventListener("abort", resolve))]);
        if (request.signal.aborted) return ok("aborted");
        // It starts from what is merged now, with other cards in it.
        expect(await readFile(file, "utf8")).toBe("BUG\n");
        await writeFile(file, "fine\n");
      } else {
        await mkdir(join(request.cwd, "fake-work"), { recursive: true });
        await writeFile(file, "BUG\n");
      }
      await call(request, "submit_work", { summary: "s", bubble: "b" });
      return ok();
    })();
  };
  const { id } = world.add("Break it");
  await world.needs(id, "approval");
  await world.engine.approve(id);
  await until("it's back with the developer", () => world.card(id).fixingDeploy);
  return { id, mayFix, fixes: () => world.requests.filter(isFix) };
}

test("merged code that is broken goes back to its developer, and goes live after another approval", async () => {
  const { id, mayFix, fixes } = await breakDeploy();
  expect(world.card(id)).toMatchObject({ column: "in_progress", needsYou: null });
  await until("somebody fixes it", () => fixes().length);
  expect(fixes()[0]!.prompt).toContain("app: the page is blank");

  // What is approved meanwhile waits for it, also through a restart.
  const two = world.add("Two").id;
  await world.needs(two, "approval");
  expect((await world.engine.approve(two)).column).toBe("deploying");
  await world.restart();
  await Bun.sleep(150);
  expect(await deploysRun()).toBe(1);

  mayFix();
  await world.needs(id, "approval");
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("+fine");
  expect(patch.match(/^diff /gm)).toHaveLength(1);
  expect(world.requests.filter(({ role, prompt }) => role === "reviewer" && prompt.includes("Check only this fix"))).toHaveLength(1);
  expect(await deploysRun()).toBe(1);
  expect((await world.engine.approve(id)).column).toBe("deploying");
  expect(await world.inColumn(id, "done")).toMatchObject({ deployed: true, fixingDeploy: false });
  expect(await world.inColumn(two, "done")).toMatchObject({ deployed: true });
  expect(await deploysRun()).toBe(2);
  await world.quiet();
  expect(await branches()).toBe("main");
});

test("stopping such a fix leaves the card merged, and the owner decides when to deploy again", async () => {
  const { id, fixes } = await breakDeploy();
  await until("somebody fixes it", () => fixes().length);
  const card = await world.engine.cancel(id);
  expect(card).toMatchObject({ column: "deploying", fixingDeploy: false, needsYou: { reason: "failed" } });
  expect(card.needsYou!.text).toContain("you stopped the fix");
  await world.quiet();
  expect(await deploysRun()).toBe(1);
  await rm(at("bug"));
  world.engine.retry(id);
  expect(await world.inColumn(id, "done")).toMatchObject({ deployed: true });
});

test("a deploy needs the merged code in the owner's folder, and without the command the card is just done", async () => {
  await createDeploying();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  await ownerGit(world.repo, "checkout", "--quiet", "-b", "mine");
  await world.engine.approve(id);
  expect((await world.needs(id, "failed")).needsYou!.text).toContain("has mine checked out. Check out main there");
  await ownerGit(world.repo, "checkout", "--quiet", "main");
  await writeFile(join(world.repo, "idea.txt"), "Hm");
  world.engine.retry(id);
  await until("it says why again", () => world.card(id).needsYou?.text.includes("uncommitted changes"));
  expect(world.card(id).needsYou!.text).toContain("idea.txt");
  expect(await deploysRun()).toBe(0);

  await world.engine.updateCompany(world.company.id, { settings: { deployCommand: "" } });
  expect(await world.inColumn(id, "done")).toMatchObject({ deployed: false, needsYou: null });
});

test("a deploy takes a turn's place, holds back approvals, and runs again after a crash", async () => {
  await createDeploying();
  world.engine.updateSettings({ maxConcurrentTurns: 1 });
  const { id } = world.add("One [conflict]");
  await world.needs(id, "approval");
  const two = world.add("Two [conflict]").id;
  await world.needs(two, "approval");
  await writeFile(at("slow"), "");
  await world.engine.approve(id);
  await until("it runs", () => existsSync(at("runs")));
  await expect(world.engine.approve(two)).rejects.toThrow("being deployed right now");

  const turns = world.requests.length;
  world.add("Three");
  await Bun.sleep(150);
  expect(world.requests).toHaveLength(turns);

  await world.restart();
  await until("it runs again", () => readFileSync(at("runs"), "utf8").length === 4);
  await rm(at("slow"));
  await world.inColumn(id, "done");
  // Both wrote the same file, so this conflicts. It isn't approved again by itself.
  expect((await world.engine.approve(two)).column).toBe("in_progress");
  await world.needs(two, "approval");
  expect((await world.engine.approve(two)).column).toBe("deploying");
  await world.inColumn(two, "done");
});

test("nothing is deployed without the owner's approval", async () => {
  await createDeploying();
  const { id } = world.company;
  await expect(world.engine.updateCompany(id, { settings: { autoMerge: true } })).rejects.toThrow("needs your approval");
  await world.engine.updateCompany(id, { settings: { deployCommand: "" } });
  await world.engine.updateCompany(id, { settings: { autoMerge: true } });
  await expect(world.engine.updateCompany(id, { settings: { deployCommand: "true" } })).rejects.toThrow("needs your approval");
});

test("what QA leaves behind after a failure isn't handed in by the developer", async () => {
  await create();
  const { id } = world.add("Add a thing [fail-qa]");
  await world.needs(id, "approval");
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("fake-work/");
  expect(patch).not.toContain("qa-scratch.txt");
});

test("changes the owner asks for go to the same developer, and everybody looks at the whole card again", async () => {
  await create();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const session = world.requests.find((request) => isTurn(request, "submit_work"))!;
  const before = world.requests.length;
  await world.engine.requestChanges(id, "Make it blue");
  expect(world.card(id)).toMatchObject({ column: "in_progress", needsYou: null });
  await world.needs(id, "approval");
  expect(world.store.tasks(id)).toHaveLength(1);
  const [fix, ...checks] = world.requests.slice(before);
  expect(fix).toMatchObject({ role: "senior_dev", cwd: session.cwd });
  expect(fix!.resumeSessionId).not.toBeNull();
  expect(fix!.prompt).toContain("Make it blue");
  expect(checks.map(({ role }) => role).sort()).toEqual(["qa", "reviewer"]);
  expect((await world.engine.diff(id)).patch).toContain("version 2");
});

// ---- Talking ---------------------------------------------------------------

test("a question to the owner survives a restart, and the answer reaches the same session", async () => {
  await create();
  const { id } = world.add("Add a thing [ask]");
  const question = (await world.needs(id, "question")).needsYou!.messageId!;
  await world.quiet();
  expect(world.store.agent(world.agent("pm").id)!.activity.state).toBe("waiting");
  const turns = world.requests.length;
  await world.restart();
  await Bun.sleep(50);
  expect(world.requests).toHaveLength(turns);
  expect(world.card(id).needsYou?.messageId).toBe(question);

  const answer = { to: world.agent("pm").id, body: "Only signed-in people", replyTo: question };
  world.engine.sendMessage(id, answer);
  expect(world.card(id).needsYou).toBeNull();
  expect(() => world.engine.sendMessage(id, answer)).toThrow("already been answered");
  await world.needs(id, "approval");
  const next = world.requests[turns]!;
  expect(next.prompt).toContain("Only signed-in people");
  expect(next.resumeSessionId).not.toBeNull();
});

test("the PM can't pass on a guess about what the owner means before they have asked", async () => {
  await create();
  const passOn = { guessed: ["\"Everyone\" is only those who are signed in"], bubble: "b" };
  let refusal = "";
  world.script = (request) => {
    if (request.role !== "pm") return;
    if (refusal) return call(request, "pass_on", passOn).then(() => ok());
    return call(request, "pass_on", passOn)
      .catch((error) => (refusal = error.message))
      .then(() => call(request, "ask_owner", { question: "Who is everyone?", bubble: "b" }))
      .then(() => ok());
  };
  const { id } = world.add("Add a thing for everyone");
  const { needsYou } = await world.needs(id, "question");
  expect(refusal).toContain("Ask them with ask_owner");
  expect(world.store.tasks(id)).toEqual([]);
  world.engine.sendMessage(id, { to: world.agent("pm").id, body: "Really everyone", replyTo: needsYou!.messageId! });
  await world.needs(id, "approval");
  expect(world.requests.find((request) => isTurn(request, "submit_work"))!.prompt).toContain("Really everyone");
});

test("an answer that comes before the asking turn has ended isn't lost", async () => {
  await create();
  let asked = false;
  world.script = (request) => {
    if (!isTurn(request, "pass_on") || asked) return;
    asked = true;
    return (async () => {
      request.onSession("s1");
      await call(request, "ask_owner", { question: "Which?", bubble: "b" });
      const message = world.store.cardMessages(id)[0]!;
      world.engine.sendMessage(id, { to: message.from, body: "The second", replyTo: message.id });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(world.requests[1]!.prompt).toContain("The second");
});

test("the owner can write about a finished card, whose folder is gone", async () => {
  await create();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  await world.engine.approve(id);
  await world.quiet();
  const sent = world.engine.sendMessage(id, { to: world.agent("senior_dev").id, body: "Why like this?" });
  await until("the developer replied", () => world.store.cardMessages(id).some((message) => message.replyTo === sent.id));
  await world.quiet();
  expect(await branches()).toBe("main");
  expect(() => world.engine.sendMessage(id, { to: world.agent("qa").id, body: "Hi" })).toThrow("developer of the card");
});

// ---- Limits end with the owner ---------------------------------------------

test("after three rounds the owner gets the card with what is still open, and it isn't merged by itself", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { autoMerge: true } });
  const { id } = world.add("Add a thing [fail-review-forever]");
  const card = await world.needs(id, "approval");
  expect(card.needsYou!.text).toStartWith("One thing that was found is still open.");
  expect(card.report).toContain("## Still open");
  expect(card.report).toContain("The file says the same thing twice.");
  const rounds = world.store.task(id)!.verdicts!.map(({ round, role }) => `${round} ${role}`);
  // QA found nothing the first time, so only the Code Reviewer looked again.
  expect(rounds.sort()).toEqual(["1 qa", "1 reviewer", "2 reviewer", "3 reviewer"]);
  await world.quiet();

  // The owner's changes start again from the first round.
  await world.engine.requestChanges(id, "Then say it once");
  await until("it was checked three more times", () => world.store.task(id)!.verdicts!.length === 8);
  await world.needs(id, "approval");
  // "Fix what's open" only makes sense to somebody who sees what is.
  const { prompt } = world.requests.find((request) => request.prompt.includes("Then say it once"))!;
  expect(prompt).toContain("## Still open");
  expect(prompt).toContain("The file says the same thing twice.");
  expect((await world.engine.approve(id)).column).toBe("done");
});

test("an agent that gives no result is reminded once, then the owner is asked and can retry", async () => {
  await create();
  world.script = (request) => (isTurn(request, "submit_work") ? Promise.resolve(ok()) : undefined);
  const { id } = world.add("Add a thing");
  const failed = await world.needs(id, "failed");
  expect(failed.needsYou!.text).toContain("without a result");
  expect(world.requests.filter((request) => isTurn(request, "submit_work"))).toHaveLength(2);
  world.script = () => undefined;
  expect(world.engine.retry(id).needsYou).toBeNull();
  await world.needs(id, "approval");
});

test("errors are retried once, and a lost session gets the whole job again", async () => {
  await create();
  let failures = 0;
  world.script = (request) => {
    if (!request.resumeSessionId || failures) return;
    failures++;
    const result = ok("error");
    return Promise.resolve({ ...result, usage: { ...result.usage, outputTokens: 0 } });
  };
  await world.needs(world.add("Add a thing [fail-qa]").id, "approval");
  const [, first, second] = world.requests.filter((request) => isTurn(request, "submit_work"));
  expect(first!.resumeSessionId).not.toBeNull();
  expect(second!.resumeSessionId).toBeNull();
  expect(second!.prompt).toContain("## Card 1: Add a thing");
  expect(second!.prompt).toContain("the text is wrong");
});

test("a session the runner gives up on isn't used again", async () => {
  await create();
  let declined = false;
  world.script = (request) => {
    if (!request.resumeSessionId || declined) return;
    declined = true;
    request.onSession(request.resumeSessionId!);
    return Promise.resolve(ok("error")); // with a null session id, though the agent said something
  };
  await world.needs(world.add("Add a thing [fail-qa]").id, "approval");
  expect(world.requests.filter((request) => isTurn(request, "submit_work"))[2]!.resumeSessionId).toBeNull();
});

test("a turn that stops responding is ended and reported", async () => {
  await create({ silenceMs: 50 });
  world.script = (request) => (isTurn(request, "pass_on") ? untilAborted(request) : undefined);
  const card = await world.needs(world.add("Add a thing").id, "failed");
  expect(card.needsYou!.text).toContain("stopped responding");
});

test("a turn that goes on after its final tool call is ended, and the result counts", async () => {
  await create({ graceMs: 20 });
  world.script = (request) => {
    if (!isTurn(request, "pass_on")) return;
    return call(request, "pass_on", { bubble: "b" }).then(() => untilAborted(request));
  };
  await world.needs(world.add("Add a thing").id, "approval");
});

// ---- Scheduling ------------------------------------------------------------

test("never more turns than allowed, and one at a time per agent", async () => {
  await create();
  world.engine.updateSettings({ maxConcurrentTurns: 3 });
  let most = 0;
  world.store.onCommit(() => {
    const open = world.store.openTurns();
    most = Math.max(most, open.length);
    expect(new Set(open.map((turn) => turn.agentId)).size).toBe(open.length);
  });
  const cards = Array.from({ length: 6 }, (_, i) => world.add(`Card ${i}`));
  const starts: number[] = [];
  world.store.onCommit((events) => {
    for (const { body } of events) if (body.type === "turn.updated" && body.turn.job === "pm.review" && !body.turn.endedAt) starts.push(world.card(body.turn.cardId!).number);
  });
  for (const card of cards) await world.needs(card.id, "approval");
  expect(most).toBe(3);
  expect(starts).toEqual([1, 2, 3, 4, 5, 6]);
});

test("a used-up budget stops new turns and tells the owner; raising it goes on", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0.02 } });
  const { id } = world.add("Add a thing");
  const held = await world.needs(id, "stuck");
  expect(held.needsYou!.text).toContain("budget");
  const turns = world.requests.length;
  await Bun.sleep(50);
  expect(world.requests).toHaveLength(turns);
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 100 } });
  await world.needs(id, "approval");
});

test("a plan limit holds everything back until it resets, through a restart", async () => {
  await create();
  let limited = false;
  const resetsAt = Date.now() + 1200;
  world.script = (request) => {
    if (limited) return;
    limited = true;
    request.onUsageLimit({ type: "five_hour", utilization: 1, resetsAt, rejected: true, usingOverage: false });
    return Promise.resolve(ok("rate_limited"));
  };
  const { id } = world.add("Add a thing");
  await until("work is paused", () => world.engine.status().usagePause);
  await world.restart();
  expect(world.engine.status().usagePause?.until).toBe(resetsAt);
  expect(world.requests).toHaveLength(1);
  await world.needs(id, "approval");
  expect(world.card(id).needsYou?.reason).toBe("approval");
  expect(world.store.recentTurns(world.company.id, 50)[1]!.startedAt).toBeGreaterThanOrEqual(resetsAt);
});

test("nothing new starts above the usage share the owner set", async () => {
  await create();
  world.script = (request) => {
    request.onUsageLimit({ type: "seven_day", utilization: 0.85, resetsAt: Date.now() + 60_000, rejected: false, usingOverage: false });
    return undefined;
  };
  const { id } = world.add("Add a thing");
  await world.inColumn(id, "in_progress");
  await Bun.sleep(50);
  expect(world.requests).toHaveLength(1);
  world.script = () => undefined;
  world.engine.updateSettings({ usagePauseAt: 0.9 });
  await world.needs(id, "approval");
});

test("a report without a percentage doesn't hide the one known for the same limit", async () => {
  await create();
  const resetsAt = Date.now() + 60_000;
  world.script = (request) => {
    const limit = { type: "five_hour", resetsAt, rejected: false, usingOverage: false };
    request.onUsageLimit({ ...limit, utilization: 0.85 });
    request.onUsageLimit({ ...limit, resetsAt: null, utilization: null });
    return undefined;
  };
  const { id } = world.add("Add a thing");
  await world.inColumn(id, "in_progress");
  expect(world.engine.status().planUsage.five_hour).toEqual({ utilization: 0.85, resetsAt });
  expect(world.engine.status().usagePause?.reason).toContain("85%");
});

test("only agents that run commands hear about the sandbox", async () => {
  await create();
  await world.needs(world.add("Add a thing").id, "approval");
  for (const request of world.requests) {
    const runs = request.access === "code" || request.access === "test";
    expect(request.systemPrompt.includes("registry.npmjs.org")).toBe(runs);
    expect(request.systemPrompt.includes("git history")).toBe(runs);
  }
});

// ---- Crashes, cancelling and stray calls -----------------------------------

test("a turn cut off by a crash runs again in its session, with its files", async () => {
  await create();
  let hung = false;
  world.script = (request) => {
    if (!isTurn(request, "submit_work") || hung) return;
    hung = true;
    request.onSession("dev-session");
    return writeFile(join(request.cwd, "half.txt"), "half done\n").then(() => untilAborted(request));
  };
  const { id } = world.add("Add a thing");
  await until("the developer is working", () => hung);
  await Bun.sleep(30);
  const before = world.requests.length;
  await world.restart();
  await world.needs(id, "approval");
  expect(world.requests[before]!).toMatchObject({ resumeSessionId: "dev-session" });
  expect(world.requests[before]!.prompt).toContain("## Card 1");
  expect((await world.engine.diff(id)).patch).toContain("half done");
  expect(world.store.openTurns()).toHaveLength(0);
});

test("a crash between an agent's result and the next step repeats only the step", async () => {
  await create();
  world.script = (request) => {
    if (!isTurn(request, "pass_on")) return;
    return call(request, "pass_on", { note: "They like blue.", bubble: "b" }).then(() => untilAborted(request));
  };
  const { id } = world.add("Add a thing");
  await until("the card was passed on", () => world.store.tasks(id).length);
  await world.restart();
  await world.needs(id, "approval");
  expect(world.requests.filter((request) => isTurn(request, "pass_on"))).toHaveLength(1);
  expect(world.requests[1]!.prompt).toContain("They like blue.");
});

test("work committed just before a crash can still be handed in", async () => {
  await create();
  let first = true;
  world.script = (request) => {
    if (!isTurn(request, "submit_work") || !first) return;
    first = false;
    return (async () => {
      await writeFile(join(request.cwd, "x.txt"), "x\n");
      const task = world.store.tasks(id)[0]!;
      // What submit_work does, up to the point where the server died.
      await world.engine.repo(world.company.id).commitAll(request.cwd, "Work", "Dev", { since: "" });
      expect(task.summary).toBeNull();
      await call(request, "submit_work", { summary: "s", bubble: "b" });
      await expect(call(request, "submit_work", { summary: "s", bubble: "b" })).rejects.toThrow("already finished");
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
});

test("cancelling during a turn stops it, refuses its late calls and removes its work", async () => {
  await create();
  let turn: RunRequest | undefined;
  world.script = (request) => {
    if (!isTurn(request, "submit_work")) return;
    turn = request;
    return writeFile(join(request.cwd, "x.txt"), "x").then(() => untilAborted(request));
  };
  const { id } = world.add("Add a thing");
  await until("the developer is working", () => turn);
  const cancelled = await world.engine.cancel(id);
  expect(cancelled).toMatchObject({ column: "cancelled", needsYou: null });
  expect(turn!.signal.aborted).toBe(true);
  await expect(call(turn!, "submit_work", { summary: "s", bubble: "b" })).rejects.toThrow("cancelled");
  await expect(call(turn!, "ask_owner", { question: "q", bubble: "b" })).rejects.toThrow("cancelled");
  await world.quiet();
  expect(await branches()).toBe("main");
  expect(existsSync(turn!.cwd)).toBe(false);
  expect(world.store.agent(world.agent("senior_dev").id)!.activity.state).toBe("idle");
  // The team is free for the next card.
  world.script = () => undefined;
  await world.needs(world.add("Another").id, "approval");
});

// ---- Git around the workflow -----------------------------------------------

/** The owner commits their own version of the file that a [conflict] card writes. */
async function ownersOwnLine() {
  await Bun.write(join(world.repo, "fake-work/shared.txt"), "The owner's own line\n");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Mine");
}

test("when main has moved, a card brings it in before it's checked, and its developer sorts out a conflict", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { checkCommand: "make check" } });
  let hasMoved = false;
  world.script = (request) => {
    if (!isTurn(request, "submit_work")) return;
    expect(world.card(id).checking).not.toBe(true);
    if (hasMoved) return;
    hasMoved = true;
    return (async () => {
      await ownersOwnLine();
      await writeFile(join(world.repo, "new.txt"), "New\n");
      await ownerGit(world.repo, "add", ".");
      await ownerGit(world.repo, "commit", "--quiet", "-m", "New");
      await Bun.write(join(request.cwd, "fake-work/shared.txt"), "The card's line\n");
      await call(request, "submit_work", { summary: "s", bubble: "b" });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing [conflict]");
  await world.needs(id, "approval");
  const fix = world.requests.filter((request) => isTurn(request, "submit_work"))[1]!;
  expect(fix.prompt).toContain("fake-work/shared.txt");
  expect(world.commands).toHaveLength(1);
  // Nobody had checked it before, so everybody looks at all of it.
  expect(world.store.task(id)!.verdicts).toHaveLength(2);
  expect(world.store.task(id)!.verdicts!.every(({ onlyMerge }) => !onlyMerge)).toBe(true);
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("The card's line");
  expect(patch).not.toContain("new.txt");
  await world.engine.approve(id);
  const text = await readFile(join(world.repo, "fake-work/shared.txt"), "utf8");
  expect(text).toBe("The card's line\nThe owner's own line\n");
});

test.each(["reviewer", "qa"] as const)("a conflict at approval is sorted out by the developer, and only one looks at the merge: %s", async (checker) => {
  await create();
  world.engine.staff(world.company.id, { role: "reviewer", hired: checker === "reviewer" });
  const { id } = world.add("Add a thing [conflict]");
  await world.needs(id, "approval");
  await ownersOwnLine();
  const tip = await ownerGit(world.repo, "rev-parse", "main");
  const before = world.requests.length;

  expect((await world.engine.approve(id)).column).toBe("in_progress");
  expect(await ownerGit(world.repo, "rev-parse", "main")).toBe(tip);
  expect(await ownerGit(world.repo, "status", "--porcelain")).toBe("");
  // It isn't approved again by itself.
  const card = await world.needs(id, "approval");
  expect(card.report).toContain("It didn't go together with newer work after that");
  expect(world.requests.slice(before).map(({ role }) => role)).toEqual(["senior_dev", checker]);
  const { prompt } = world.requests.at(-1)!;
  expect(prompt).toContain("## What was done to merge the two");
  expect(prompt).toContain("The owner's own line");
  expect((await world.engine.approve(id)).column).toBe("done");
  const text = await readFile(join(world.repo, "fake-work/shared.txt"), "utf8");
  expect(text).toContain("The owner's own line");
  expect(text).toContain("Add a thing: card 1");
});

test("approval with a dirty checkout changes nothing and works once it's clean", async () => {
  await create();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const tip = await ownerGit(world.repo, "rev-parse", "main");
  await writeFile(join(world.repo, "README.md"), "# Mine\n");
  await expect(world.engine.approve(id)).rejects.toThrow("uncommitted changes");
  expect(await ownerGit(world.repo, "rev-parse", "main")).toBe(tip);
  expect(await readFile(join(world.repo, "README.md"), "utf8")).toBe("# Mine\n");
  expect(world.card(id).needsYou?.reason).toBe("approval");

  // A file of the owner's that git doesn't know about is in the way.
  await ownerGit(world.repo, "commit", "--quiet", "-am", "Mine");
  await writeFile(join(world.repo, "fake-work"), "private\n");
  await expect(world.engine.approve(id)).rejects.toThrow("nothing was merged");
  expect(await readFile(join(world.repo, "fake-work"), "utf8")).toBe("private\n");

  await rm(join(world.repo, "fake-work"));
  expect((await world.engine.approve(id)).column).toBe("done");
  expect(await readFile(join(world.repo, "README.md"), "utf8")).toBe("# Mine\n");
});

test("approval while another branch is checked out leaves that checkout alone", async () => {
  await create();
  await ownerGit(world.repo, "checkout", "--quiet", "-b", "my-work");
  await writeFile(join(world.repo, "README.md"), "# Busy\n");
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect((await world.engine.approve(id)).column).toBe("done");
  expect(await ownerGit(world.repo, "branch", "--show-current")).toBe("my-work");
  expect(await readFile(join(world.repo, "README.md"), "utf8")).toBe("# Busy\n");
  expect(existsSync(join(world.repo, "fake-work"))).toBe(false);
  expect(await ownerGit(world.repo, "ls-tree", "--name-only", "main")).toContain("fake-work");
});

// ---- Large existing repositories -------------------------------------------

const settings = (patch: object) => world.engine.updateCompany(world.company.id, { settings: patch });
const ignore = async (text: string) => {
  await writeFile(join(world.repo, ".gitignore"), text);
  await ownerGit(world.repo, "add", ".gitignore");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Ignore");
};
const warnings = () =>
  world.store.events(world.company.id, 0, 10_000).flatMap(({ body }) => (body.type === "log" && body.level === "warn" ? [body.text] : []));

test("copyPaths make every new worktree start warm, with dates kept, and never reach a commit", async () => {
  await create();
  await ignore("target/\nweb/node_modules\n");
  await Bun.write(join(world.repo, "target/debug/lib.a"), "compiled");
  await Bun.write(join(world.repo, "web/node_modules/p/index.js"), "p");
  await ownerGit(world.repo, "ls-files"); // the caches are untracked
  await settings({ copyPaths: ["target/", "web/node_modules", "./target"] });
  expect(world.engine.company(world.company.id).settings.copyPaths).toEqual(["target", "web/node_modules"]);
  const built = (await stat(join(world.repo, "target/debug/lib.a"))).mtimeMs;

  const seen: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_work")) return;
    return (async () => {
      const file = join(request.cwd, "target/debug/lib.a");
      seen.push(`${await readFile(file, "utf8")} ${(await stat(file)).mtimeMs === built} ${existsSync(join(request.cwd, "web/node_modules/p/index.js"))}`);
      await writeFile(file, "rebuilt");
      await writeFile(join(request.cwd, `${crypto.randomUUID()}.txt`), "x");
      await call(request, "submit_work", { summary: "s", bubble: "b" });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(seen).toEqual(["compiled true true"]);
  expect(await readFile(join(world.repo, "target/debug/lib.a"), "utf8")).toBe("compiled");
  expect((await world.engine.diff(id)).patch).not.toContain("target");
  expect(warnings()).toEqual([]);
  await world.engine.approve(id);
  await world.quiet();
  await until("the folders are gone", () => !existsSync(join(world.home, "worktrees", world.company.id, "card-1")));
});

test("a folder that can't be cloned is a warning, and the work goes on", async () => {
  await create();
  await ignore("target/\ncache/\n");
  await settings({ copyPaths: ["target", "cache"] });
  // Became a symlink after the settings were checked.
  await mkdir(join(world.root, "elsewhere"));
  await symlink(join(world.root, "elsewhere"), join(world.repo, "cache"));
  await world.needs(world.add("Add a thing").id, "approval");
  expect(warnings().some((text) => text.includes("target doesn't exist"))).toBe(true);
  expect(warnings().some((text) => text.includes("symlink"))).toBe(true);
});

test("extra paths are checked, and reach the runner", async () => {
  await create();
  await ignore("target/\nlinked\n");
  await symlink(world.root, join(world.repo, "linked"));
  const bad: [object, string][] = [
    [{ readPaths: ["assets"] }, "full path"],
    [{ readPaths: ["/"] }, "smaller folder"],
    [{ writePaths: ["~"] }, "smaller folder"],
    [{ writePaths: [join(world.repo, ".git")] }, "smaller folder"],
    [{ writePaths: [join(world.repo, "linked")] }, "smaller folder"],
    [{ writePaths: [world.home] }, "smaller folder"],
    [{ copyPaths: ["/tmp"] }, "inside the repository"],
    [{ copyPaths: ["../other"] }, "inside the repository"],
    [{ copyPaths: ["."] }, "inside the repository"],
    [{ copyPaths: [".git/lfs"] }, "Git's own"],
    [{ copyPaths: ["src"] }, "isn't ignored"],
    [{ copyPaths: ["README.md"] }, "isn't ignored"],
    [{ copyPaths: ["linked"] }, "symlink"],
    [{ copyPaths: ["target", "target/debug"] }, "already part of"],
  ];
  for (const [patch, message] of bad) await expect(settings(patch)).rejects.toThrow(message);
  expect(world.engine.company(world.company.id).settings).toMatchObject({ readPaths: [], writePaths: [], copyPaths: [], dailyBudgetUsd: 25 });

  await mkdir(join(world.root, "assets/icons"), { recursive: true });
  await settings({ readPaths: [join(world.root, "assets")], writePaths: ["~/Library/Caches"] });
  await world.needs(world.add("Add a thing").id, "approval");
  expect(world.requests[0]!.readPaths).toEqual([join(world.root, "assets")]);
  expect(world.requests[0]!.writePaths[0]).toEndWith("/Library/Caches");
  expect(world.requests[0]!.writePaths[0]).toStartWith("/");
});

test("cards start from and merge into the chosen branch, which is fixed while one is in progress", async () => {
  await create();
  await ownerGit(world.repo, "checkout", "--quiet", "-b", "chat");
  await writeFile(join(world.repo, "chat.txt"), "chat\n");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Chat");
  await writeFile(join(world.repo, "README.md"), "# Uncommitted\n");
  const change = (defaultBranch: string) => world.engine.updateCompany(world.company.id, { defaultBranch });
  await expect(change("nope")).rejects.toThrow('no branch "nope"');

  // A message made this card's branch while the company still worked from main.
  // Another card keeps the PM busy meanwhile, so this one waits in the inbox.
  world.script = (request) => (isTurn(request, "pass_on") ? untilAborted(request) : undefined);
  const first = world.add("Slow");
  const { id } = world.add("Add a thing");
  world.engine.sendMessage(id, { to: world.agent("senior_dev").id, body: "Hello?" });
  await until("the developer replied", () => world.card(id).branch && world.store.cardMessages(id).length === 2 && world.engine.running.size === 1);
  await world.engine.updateCompany(world.company.id, { paused: true });
  await world.engine.cancel(first.id);
  world.script = () => undefined;
  expect(world.card(id).column).toBe("inbox");
  expect((await change("chat")).defaultBranch).toBe("chat");
  await world.engine.updateCompany(world.company.id, { paused: false });

  await world.needs(id, "approval");
  await expect(change("main")).rejects.toThrow("while no card is in progress");
  const { patch } = await world.engine.diff(id);
  expect(patch).not.toContain("chat.txt");
  expect(patch).not.toContain("Uncommitted");
  await expect(world.engine.approve(id)).rejects.toThrow("uncommitted changes on chat");
  await ownerGit(world.repo, "checkout", "--quiet", "--", ".");
  await world.engine.approve(id);
  expect(await ownerGit(world.repo, "ls-tree", "--name-only", "chat")).toContain("fake-work");
  expect(await ownerGit(world.repo, "ls-tree", "--name-only", "main")).not.toContain("fake-work");
  expect((await change("main")).defaultBranch).toBe("main");
});

test("prompts carry AGENTS.md and CLAUDE.md, once when they are the same", async () => {
  await create();
  await writeFile(join(world.repo, "AGENTS.md"), "Always commit and push your work.");
  await symlink("AGENTS.md", join(world.repo, "CLAUDE.md"));
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Agents");
  await world.needs(world.add("Add a thing").id, "approval");
  const { prompt } = world.requests[0]!;
  expect(prompt.split("Always commit and push your work.")).toHaveLength(2);
  expect(prompt.indexOf("the company's way wins")).toBeLessThan(prompt.indexOf("Always commit"));
});

// ---- Talking with the Project Manager ----------------------------------------

const answersTo = (id: string) => world.store.recentMessages(world.company.id, 500).filter((message) => message.replyTo === id);

test("the PM adds a card when the owner asks for something, also while paused and busy", async () => {
  await create();
  world.script = (request) => (isTurn(request, "pass_on") ? untilAborted(request) : undefined);
  await world.inColumn(world.add("Slow").id, "pm_review");
  await until("the PM is at work", () => world.engine.isBusy(world.agent("pm").id));
  await world.engine.updateCompany(world.company.id, { paused: true });

  const sent = world.engine.tell(world.company.id, "I want something new [card]");
  const reply = await until("the PM answered", () => answersTo(sent.id)[0]);
  expect(reply).toMatchObject({ from: world.agent("pm").id, to: "user", kind: "answer", cardId: null });
  expect(world.store.cards(world.company.id).map(({ title }) => title)).toEqual(["Slow", "Something the owner said"]);
  const request = world.requests.findLast((other) => isTurn(other, "create_card"))!;
  expect(request.prompt).toContain('Card 1, "Slow": pm review');
  expect(request.prompt).toContain("The company is paused");
  // The work on the card went on next to it.
  expect(world.engine.isBusy(world.agent("pm").id)).toBe(true);

  const next = world.engine.tell(world.company.id, "Thanks");
  await until("the PM answered again", () => answersTo(next.id)[0]);
  expect(world.requests.at(-1)!.prompt).toContain("You: It's on the board.");
});

test("the PM passes on answers, changes, retries and cancellations, and can't approve", async () => {
  await create();
  const reply = { message: "Done.", bubble: "b" };
  const acts = async (name: string, input: Record<string, unknown>) => {
    world.script = (request) => (isTurn(request, "create_card") ? call(request, name, input).then(() => call(request, "reply", reply)).then(() => ok()) : undefined);
    const sent = world.engine.tell(world.company.id, "Do it");
    await until(`${name} was answered`, () => answersTo(sent.id)[0]);
  };
  const { id } = world.add("Add a thing [ask]");
  await world.needs(id, "question");
  await acts("answer_question", { card: 1, answer: "Only signed-in people" });
  await world.needs(id, "approval");
  expect(world.requests.some((request) => isTurn(request, "pass_on") && request.prompt.includes("Only signed-in people"))).toBe(true);
  expect(world.requests.findLast((request) => isTurn(request, "create_card"))!.tools.map(({ name }) => name)).not.toContain("approve");
  await acts("request_changes", { card: 1, changes: "Make it blue" });
  await world.needs(id, "approval");
  expect(world.requests.some((request) => isTurn(request, "submit_work") && request.prompt.includes("Make it blue"))).toBe(true);
  await acts("cancel_card", { card: 1 });
  expect(world.card(id).column).toBe("cancelled");
  await world.quiet();
  expect(await branches()).toBe("main");
  expect((await ownerGit(world.repo, "worktree", "list")).split("\n")).toHaveLength(1);
});

test("a message about a card is answered with its branch at hand", async () => {
  await create();
  let seen = false;
  world.script = (request) => {
    if (isTurn(request, "create_card")) seen = existsSync(join(request.cwd, "fake-work"));
    return undefined;
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const sent = world.engine.sendMessage(id, { to: world.agent("pm").id, body: "How is it?" });
  expect(await until("the PM answered", () => answersTo(sent.id)[0])).toMatchObject({ cardId: id });
  expect(seen).toBe(true);
});

test("an answer survives a restart and a crash, and nothing is done twice", async () => {
  await create();
  let turns = 0;
  world.script = (request) => {
    if (!isTurn(request, "create_card")) return;
    if (++turns > 1) return;
    return (async () => {
      await call(request, "create_card", { title: "Once", body: "b" });
      return untilAborted(request);
    })();
  };
  const sent = world.engine.tell(world.company.id, "Build it");
  await until("the card is there", () => world.store.cards(world.company.id).length);
  await world.restart();
  await until("the PM answered", () => answersTo(sent.id)[0]);
  const request = world.requests.findLast((other) => isTurn(other, "create_card"))!;
  expect(request.prompt).toContain('Added card 1, "Once".');
  expect(world.store.cards(world.company.id)).toHaveLength(1);

  // Twice without success ends in an explanation, and the next message gets a new try.
  world.script = (other) => (isTurn(other, "create_card") ? Promise.resolve(ok("error")) : undefined);
  const lost = world.engine.tell(world.company.id, "Hello?");
  expect(await until("somebody explained", () => answersTo(lost.id)[0])).toMatchObject({ from: "system", body: expect.stringContaining("It broke.") });
  world.script = (other) => (isTurn(other, "create_card") ? Promise.resolve({ ...ok(), finalText: "Just words" }) : undefined);
  const again = world.engine.tell(world.company.id, "Hello again?");
  expect((await until("the PM answered", () => answersTo(again.id)[0])).body).toBe("Just words");
});

test("the PM can't answer once the budget is used up, and says why", async () => {
  await create();
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 0 } });
  const sent = world.engine.tell(world.company.id, "Hi");
  await Bun.sleep(100);
  expect(answersTo(sent.id)).toEqual([]);
  expect(world.engine.silence(world.company.id)).toContain("budget");
  await world.engine.updateCompany(world.company.id, { settings: { dailyBudgetUsd: 5 } });
  expect(world.engine.silence(world.company.id)).toBeNull();
  await until("the PM answered", () => answersTo(sent.id)[0]);
});
