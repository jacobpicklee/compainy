// The Code Reviewer and InfoSec, who check work on its way through a card.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync } from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OPTIONAL_ROLES, type OptionalRole } from "../../shared/types.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import type { JobKind } from "../store.ts";
import { call, ok, ownerGit, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async () => (world = await World.create());

const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const turnsOf = (tool: string) => world.requests.filter((request) => isTurn(request, tool));
const jobs = (id: string) => world.store.cardJobs(id).map(({ kind }) => kind);
const count = (id: string, kind: JobKind) => jobs(id).filter((other) => other === kind).length;
const staff = (role: OptionalRole, hired: boolean) => world.engine.staff(world.company.id, { role, hired });
const untilAborted = (request: RunRequest) =>
  new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));

/** Has the Architect design just one task. */
const oneTask = (request: RunRequest) =>
  isTurn(request, "submit_design")
    ? call(request, "submit_design", { design: "D", bubble: "b", tasks: [{ title: "One", description: "Do it", acceptance: ["It works"], assignee: "senior" }] }).then(() => ok())
    : undefined;
/** Plays the developer, who writes this file. */
const writes = (request: RunRequest, file: string, text = `${crypto.randomUUID()}\n`) =>
  isTurn(request, "submit_work")
    ? writeFile(join(request.cwd, file), text).then(() => call(request, "submit_work", { summary: "s", bubble: "b" })).then(() => ok())
    : undefined;
const finding = { where: "a.ts:1", problem: "It's there twice.", instead: "Call the first one." };
const hole = { title: "Open door", where: "a.ts:1", attack: "Walk in.", fix: "Close it." };

// ---- The way through both ----------------------------------------------------

test("every task is reviewed before QA, and the card is checked before the PM reports", async () => {
  await create();
  world.script = oneTask;
  const statuses = new Set<string>();
  world.store.onCommit((events) => {
    for (const { body } of events) if (body.type === "task.updated") statuses.add(`${body.task.status} ${world.card(body.task.cardId).column}`);
  });
  const { id } = world.add("Add a thing");
  const card = await world.needs(id, "approval");
  expect(jobs(id)).toEqual(["pm.review", "architect.design", "dev.work", "reviewer.review", "qa.test", "architect.sign_off", "infosec.check", "pm.wrap_up"]);
  expect(statuses).toContain("review in_progress");
  expect(world.store.tasks(id)[0]).toMatchObject({ review: "**Approved.**", status: "merged" });
  expect(card.security).toContain("Nothing blocking found");

  const [review] = turnsOf("submit_review");
  expect(review).toMatchObject({ access: "read", role: "reviewer" });
  for (const part of ["## Task 1", "## The developer's summary", "## Requirements", "## Design", "+Add a thing: task 1"]) expect(review!.prompt).toContain(part);
  expect(turnsOf("submit_security")[0]).toMatchObject({ access: "test", role: "infosec" });
  expect(turnsOf("submit_report")[0]!.prompt).toContain("## InfoSec's verdict\n\n**Nothing blocking found.**");

  // InfoSec's fake leaves this in the folder that the PM's docs are committed from.
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("FAKE-NOTES.md");
  expect(patch).not.toContain("security-scratch.txt");
});

test("changes to nothing but Markdown need no check, and the report doesn't claim one", async () => {
  await create();
  world.script = (request) => oneTask(request) ?? writes(request, "GUIDE.md");
  const { id } = world.add("Explain it");
  const card = await world.needs(id, "approval");
  expect(jobs(id)).not.toContain("reviewer.review");
  expect(jobs(id)).not.toContain("infosec.check");
  expect(card.security).toBeFalsy();
  expect(turnsOf("submit_report")[0]!.prompt).toContain("Nobody checked the security of this card.");
});

test("cards, tasks and agents from before there were checks go through them", async () => {
  await create();
  world.script = (request) => oneTask(request) ?? (isTurn(request, "submit_work") ? untilAborted(request) : undefined);
  const { id } = world.add("Add a thing [fail-review]");
  await until("the developer is working", () => turnsOf("submit_work").length);
  const [task] = world.store.tasks(id);
  expect([task!.review, task!.reviewRounds, world.card(id).security]).toEqual([undefined, undefined, null]);
  const { security: _, ...old } = world.card(id);
  world.store.putCard(old);
  world.script = oneTask;
  await world.restart();
  await world.needs(id, "approval");
  expect(world.store.tasks(id)[0]!.reviewRounds).toBe(1);
});

// ---- Code review -------------------------------------------------------------

test("a task that is sent back shows the developer the review, and comes back to the reviewer", async () => {
  await create();
  world.script = oneTask;
  const { id } = world.add("Add a thing [fail-review]");
  await world.needs(id, "approval");
  expect(jobs(id).slice(2, 7)).toEqual(["dev.work", "reviewer.review", "dev.fix", "reviewer.review", "qa.test"]);
  const fix = turnsOf("submit_work")[1]!.prompt;
  expect(fix).toContain("why it should stay as it is");
  expect(fix).toContain("## The Code Reviewer's review\n\n**Sent back.**\n\n### 1. fake-work/");
  expect(fix).toContain("**Instead:** Say it once.");
  const [first, second] = turnsOf("submit_review");
  expect(second!.prompt).toContain("## Your previous review");
  expect(second!.prompt).toContain("accept a good reason");
  expect(first!.resumeSessionId).toBeNull();
  expect(second!.resumeSessionId).not.toBeNull();
  expect(world.store.tasks(id)[0]).toMatchObject({ reviewRounds: 1, review: "**Approved.**" });
});

test("a review needs findings exactly when it isn't an approval", async () => {
  await create();
  const errors: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_review") || errors.length) return oneTask(request);
    return (async () => {
      for (const input of [{ approved: true, findings: [finding] }, { approved: false }]) {
        await call(request, "submit_review", { ...input, bubble: "b" }).catch((error) => errors.push(error.message));
      }
      await call(request, "submit_review", { approved: true, notes: "Neat.", bubble: "b" });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(errors).toEqual([expect.stringContaining("without findings"), expect.stringContaining("at least one finding")]);
  expect(world.store.tasks(id)[0]!.review).toBe("**Approved.**\n\n### Notes\n\nNeat.");
});

test("when the reviewer keeps sending a task back, the Architect can let it go to QA as it is", async () => {
  await create();
  world.script = oneTask;
  const { id } = world.add("Add a thing [fail-review-forever]");
  await world.needs(id, "approval");
  expect([count(id, "reviewer.review"), count(id, "dev.fix"), count(id, "architect.settle"), count(id, "qa.test")]).toEqual([3, 2, 1, 1]);
  const settle = turnsOf("settle_review")[0]!;
  expect(settle.tools.map(({ name }) => name)).toEqual(["settle_review"]);
  expect(settle.prompt).toContain("sent this task back 3 times");
  expect(settle.prompt).toContain("Say it once.");
});

test("what the Architect wants changed goes to the developer, and from there to QA, until the task is rewritten", async () => {
  await create();
  let failures = 0;
  world.script = (request) => {
    if (isTurn(request, "settle_review")) return call(request, "settle_review", { changes: "Drop the second one.", bubble: "b" }).then(() => ok());
    // Enough for the Architect to rewrite the task.
    if (isTurn(request, "submit_qa") && failures++ < 3) return call(request, "submit_qa", { passed: false, report: "No", bubble: "b" }).then(() => ok());
    return oneTask(request);
  };
  const { id } = world.add("Add a thing [fail-review-forever]");
  await until("it goes back to the developer", () => turnsOf("submit_work").length === 4);
  const { prompt } = turnsOf("submit_work")[3]!;
  expect(prompt).toContain("the Architect decided");
  expect(prompt).toContain("## What the Architect wants changed\n\nDrop the second one.");
  await world.needs(id, "approval");
  const rest = jobs(id).slice(jobs(id).indexOf("architect.settle") + 1);
  expect(rest.slice(0, 8)).toEqual(["dev.fix", "qa.test", "dev.fix", "qa.test", "dev.fix", "qa.test", "architect.escalation", "dev.fix"]);
  expect(rest[8]).toBe("reviewer.review");
});

// ---- InfoSec -----------------------------------------------------------------

test("what InfoSec finds becomes one task for the Senior Developer, and the card is checked again", async () => {
  await create();
  world.script = (request) =>
    isTurn(request, "submit_security") && turnsOf("submit_security").length === 1
      ? call(request, "submit_security", { blocking: [hole, { ...hole, title: "Open window" }], notes: "N", bubble: "b" }).then(() => ok())
      : oneTask(request);
  const { id } = world.add("Add a thing");
  let stale = false;
  world.store.onCommit(() => (stale ||= world.card(id).column === "in_progress" && !!world.card(id).security));
  const card = await world.needs(id, "approval");
  expect(jobs(id).slice(6)).toEqual(["infosec.check", "dev.work", "reviewer.review", "qa.test", "architect.sign_off", "infosec.check", "pm.wrap_up"]);
  const tasks = world.store.tasks(id);
  expect(tasks).toHaveLength(2);
  expect(tasks[1]).toMatchObject({ assigneeId: world.agent("senior_dev").id, title: "Close the security holes", status: "merged" });
  for (const part of ["Open door", "Open window", "**Attack:** Walk in.", "**Fix:** Close it."]) expect(tasks[1]!.description).toContain(part);
  const reports = world.store.cardMessages(id).filter(({ from, kind }) => from === world.agent("infosec").id && kind === "report");
  expect(reports.map(({ to }) => to)).toEqual([world.agent("pm").id, world.agent("pm").id]);
  expect(reports[0]!.body).toStartWith("**Has to be fixed.**");
  expect(stale).toBe(false);
  expect(card.security).toStartWith("**Nothing blocking found.**");

  world.engine.requestChanges(id, "Make it blue");
  await world.inColumn(id, "in_progress");
  expect(world.card(id).security).toBeNull();
});

test("a conflict with the default branch makes the card's security unknown again", async () => {
  await create();
  const { id } = world.add("Add a thing [conflict]");
  expect((await world.needs(id, "approval")).security).toBeTruthy();
  await Bun.write(join(world.repo, "fake-work/shared.txt"), "Mine\n");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Mine");
  expect(await world.engine.approve(id)).toMatchObject({ column: "in_progress", security: null });
  expect((await world.needs(id, "approval")).security).toBeTruthy();
});

test("InfoSec can't keep sending a card back without asking the owner, whose answer allows another round", async () => {
  await create();
  const refusals: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_security")) return oneTask(request);
    return (async () => {
      await call(request, "submit_security", { blocking: [hole], notes: "N", bubble: "b" }).catch(async (error) => {
        refusals.push(error.message);
        await call(request, "ask_owner", { question: "Go on?", bubble: "b" });
      });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  const { needsYou } = await world.needs(id, "question");
  expect(refusals).toEqual([expect.stringContaining("ask_owner")]);
  expect(world.store.tasks(id)).toHaveLength(3);
  world.engine.sendMessage(id, { to: world.agent("infosec").id, body: "Once more", replyTo: needsYou!.messageId! });
  await until("there is another task", () => world.store.tasks(id).length === 4);
  expect(refusals).toHaveLength(1);
});

test("InfoSec hears about new vulnerabilities when the card changes a lockfile, or why not", async () => {
  await create();
  // Stands in for osv-scanner: reports what the test wrote into each lockfile, and checks how it is called.
  const bin = join(world.root, "bin");
  await mkdir(bin);
  await writeFile(
    join(bin, "osv-scanner"),
    `#!${process.execPath}
const args = process.argv.slice(2);
if (!args.includes("--offline-vulnerabilities") || !args.includes("--no-resolve") || process.cwd().includes("worktrees")) process.exit(127);
const results = [];
for (const [i, arg] of args.entries()) if (arg === "-L") {
  const text = await Bun.file(args[i + 1]).text();
  if (text.includes("broken")) { console.error("The oven is cold."); process.exit(127); }
  results.push({ source: { path: args[i + 1] }, packages: JSON.parse(text).map((name) => ({ package: { name, version: "1.0", ecosystem: "npm" }, groups: [{ ids: ["GHSA-" + name], aliases: ["CVE-" + name], max_severity: "9.8" }], vulnerabilities: [{ id: "GHSA-" + name, summary: "Bad." }] })) });
}
console.log(JSON.stringify({ results }));
process.exit(1);
`,
  );
  chmodSync(join(bin, "osv-scanner"), 0o755);
  await writeFile(join(world.repo, "bun.lock"), '["old"]');
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Lock");
  const path = process.env.PATH;
  await mkdir(join(world.root, "only-git"));
  await symlink(Bun.which("git")!, join(world.root, "only-git/git"));
  const prompt = async (lockfile: string) => {
    world.script = (request) => oneTask(request) ?? writes(request, "bun.lock", lockfile);
    await world.needs(world.add("Add a package").id, "approval");
    return turnsOf("submit_security").at(-1)!.prompt;
  };
  try {
    process.env.PATH = `${bin}:${path}`;
    const found = await prompt('["old", "new"]');
    expect(found).toContain("This card changes `bun.lock`. Known vulnerabilities it adds: 1. These files had 1 before.\n\n- new 1.0: CVE-new, severity 9.8 of 10. Bad.");
    expect(found).not.toContain("CVE-old");
    expect(await prompt("broken")).toContain("were not scanned for known vulnerabilities: osv-scanner failed. The oven is cold.");
    process.env.PATH = join(world.root, "only-git");
    expect(await prompt("[]")).toContain("were not scanned for known vulnerabilities: osv-scanner isn't installed");
  } finally {
    process.env.PATH = path;
  }
});

// ---- Crashes -----------------------------------------------------------------

test.each([
  ["submit_review", "reviewer.review", "qa.test"],
  ["settle_review", "architect.settle", "qa.test"],
  ["submit_security", "infosec.check", "pm.wrap_up"],
] as const)("a restart in the middle of %s carries on, and what was left behind is gone", async (tool, kind, next) => {
  await create();
  world.script = (request) => {
    if (!isTurn(request, tool)) return oneTask(request);
    request.onSession(`${tool}-session`);
    const left = tool === "submit_security" ? writeFile(join(request.cwd, "half.txt"), "x") : Promise.resolve();
    return left.then(() => untilAborted(request));
  };
  const { id } = world.add(`Add a thing${tool === "settle_review" ? " [fail-review-forever]" : ""}`);
  await until("the turn has begun", () => turnsOf(tool).length);
  await Bun.sleep(30);
  world.script = oneTask;
  await world.restart();
  await world.needs(id, "approval");
  expect(turnsOf(tool)).toHaveLength(2);
  expect(turnsOf(tool)[1]!.resumeSessionId).toBe(`${tool}-session`);
  expect([count(id, kind), count(id, next)]).toEqual([1, 1]);
  expect((await world.engine.diff(id)).patch).not.toContain("half.txt");
});

// ---- Hiring and letting go ---------------------------------------------------

test("people are hired and let go, and it's the same person who comes back", async () => {
  await create();
  const team = world.store.agents(world.company.id);
  expect(team).toHaveLength(10);
  expect(new Set(team.map(({ name }) => name)).size).toBe(10);
  const reviewer = world.agent("reviewer");
  expect(reviewer).toMatchObject({ model: "claude-opus-5-5", effort: "medium" });
  expect(world.agent("infosec")).toMatchObject({ model: "claude-opus-5-5", effort: "high" });

  const seq = world.store.lastSeq();
  expect(staff("reviewer", true)).toEqual(reviewer);
  expect(world.store.lastSeq()).toBe(seq);
  expect(staff("reviewer", false)).toMatchObject({ id: reviewer.id, away: true });
  expect(staff("reviewer", false)).toMatchObject({ id: reviewer.id, away: true });
  expect(world.engine.snapshot(world.company.id).agents).toHaveLength(10);
  expect(staff("reviewer", true)).toMatchObject({ id: reviewer.id, name: reviewer.name, away: false });
});

/** A company from before there were optional roles. */
async function createOld() {
  await create();
  const company = { ...world.company, id: crypto.randomUUID() };
  world.store.putCompany(company);
  for (const agent of world.store.agents(world.company.id)) {
    if (!OPTIONAL_ROLES.some((role) => role === agent.role)) world.store.putAgent({ ...agent, id: crypto.randomUUID(), companyId: company.id });
  }
  world.company = company;
}

test("an existing company works as before until somebody is hired, also in the middle of a card", async () => {
  await createOld();
  expect(() => staff("infosec", false)).toThrow("Nobody has that job here");
  world.script = oneTask;
  const first = world.add("One").id;
  await world.needs(first, "approval");
  expect(jobs(first)).toEqual(["pm.review", "architect.design", "dev.work", "qa.test", "architect.sign_off", "pm.wrap_up"]);

  const names = world.store.agents(world.company.id).map(({ name }) => name);
  world.script = (request) => {
    if (isTurn(request, "submit_work")) expect([staff("reviewer", true).away, staff("infosec", true).away]).toEqual([false, false]);
    return oneTask(request);
  };
  const second = world.add("Two").id;
  await world.needs(second, "approval");
  expect([count(second, "reviewer.review"), count(second, "infosec.check")]).toEqual([1, 1]);
  expect(names).not.toContain(world.agent("reviewer").name);
  expect(world.agent("infosec").name).not.toBe(world.agent("reviewer").name);
});

test("people who are away get no jobs, and nobody hears of them", async () => {
  await create();
  staff("reviewer", false);
  const { name } = staff("infosec", false);
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const sent = world.engine.tell(world.company.id, "How is it going?");
  await until("the PM answered", () => world.store.recentMessages(world.company.id, 50).some(({ replyTo }) => replyTo === sent.id));
  expect(world.store.recentTurns(world.company.id, 100).some(({ job }) => job === "reviewer.review" || job === "infosec.check")).toBe(false);
  for (const request of world.requests) {
    for (const text of [request.systemPrompt, request.prompt]) {
      expect(text).not.toContain("(Code Reviewer)");
      expect(text).not.toContain(`${name} (InfoSec`);
    }
  }
});

const steps = [
  ["reviewer", "submit_review", "reviewer.review", "qa.test"],
  ["infosec", "submit_security", "infosec.check", "pm.wrap_up"],
] as const;

test.each(steps)("letting the %s go in the middle of their turn stops it, and the card goes on", async (role, tool, kind, next) => {
  await create();
  let turn: RunRequest | undefined;
  world.script = (request) => {
    if (!isTurn(request, tool)) return oneTask(request);
    turn = request;
    // Writes one last file while it is being stopped.
    return untilAborted(request).then(async (result) => {
      await Bun.sleep(50);
      if (role === "infosec") await writeFile(join(request.cwd, "left.txt"), "x");
      return result;
    });
  };
  const { id } = world.add("Add a thing");
  await until("the turn has begun", () => turn);
  staff(role, false);
  expect(turn!.signal.aborted).toBe(true);
  await expect(call(turn!, tool, { approved: true, notes: "N", bubble: "b" })).rejects.toThrow("already over");
  const card = await world.needs(id, "approval");
  expect(world.store.cardJobs(id).find((job) => job.kind === kind)!.state).toBe("cancelled");
  expect(count(id, next)).toBe(1);
  expect((await world.engine.diff(id)).patch).not.toContain("left.txt");
  expect(world.agent(role).activity.state).toBe("idle");
  if (role === "infosec") expect(card.security).toBeFalsy();
});

test.each(steps)("letting the %s go gets past a check that failed, also through a crash", async (role, tool, kind, next) => {
  await create();
  world.script = (request) => {
    if (!isTurn(request, tool)) return oneTask(request);
    return (role === "infosec" ? writeFile(join(request.cwd, "left.txt"), "x") : Promise.resolve()).then(() => ok());
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "failed");
  expect(staff(role, false).away).toBe(true);
  expect(world.card(id).needsYou).toBeNull();
  await world.restart();
  await world.needs(id, "approval");
  expect([count(id, kind), count(id, next)]).toEqual([1, 1]);
  expect((await world.engine.diff(id)).patch).not.toContain("left.txt");
});

test.each(steps)("letting the %s go skips a job that is still queued", async (role, tool, kind, next) => {
  await create();
  world.script = oneTask;
  world.store.onCommit(() => {
    const company = world.engine.company(world.company.id);
    if (!company.paused && world.store.jobs("queued").some((job) => job.kind === kind)) world.store.putCompany({ ...company, paused: true });
  });
  const { id } = world.add("Add a thing");
  const queued = await until("the job is queued", () => world.engine.company(world.company.id).paused && world.store.cardJobs(id).find((job) => job.kind === kind));
  await until("nobody works", () => !world.engine.running.size);
  expect(queued.state).toBe("queued");
  staff(role, false);
  // Even a paused company takes this step, because it needs nobody.
  await until("the next job is queued", () => count(id, next) === 1);
  await world.engine.updateCompany(world.company.id, { paused: false });
  await world.needs(id, "approval");
  expect(turnsOf(tool)).toHaveLength(0);
  expect(world.store.cardJobs(id).find((job) => job.kind === kind)!.state).toBe("cancelled");
});

test("letting InfoSec go withdraws their question to the owner", async () => {
  await create();
  world.script = (request) =>
    isTurn(request, "submit_security") ? call(request, "ask_owner", { question: "Is it public?", bubble: "b" }).then(() => ok()) : oneTask(request);
  const { id } = world.add("Add a thing");
  const { needsYou } = await world.needs(id, "question");
  staff("infosec", false);
  expect(() => world.engine.sendMessage(id, { to: "x", body: "Yes", replyTo: needsYou!.messageId! })).toThrow("Nobody is waiting");
  await world.needs(id, "approval");
});
