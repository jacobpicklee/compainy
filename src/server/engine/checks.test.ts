// Those who check a finished card: the Code Reviewer and QA, side by side.
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { chmodSync, existsSync } from "node:fs";
import { mkdir, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { OPTIONAL_ROLES, type OptionalRole, type Role, type Task } from "../../shared/types.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import { call, ok, ownerGit, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());
const create = async () => (world = await World.create());

const isTurn = (request: RunRequest, tool: string) => request.tools.some((other) => other.name === tool);
const turnsOf = (role: Role, tool = "submit_review") => world.requests.filter((request) => request.role === role && isTurn(request, tool));
const fixes = () => world.requests.filter((request) => isTurn(request, "submit_work")).slice(1);
const jobs = (id: string) => world.store.cardJobs(id).map(({ kind }) => kind);
/** Who looked in which round, and how many things they found. */
const rounds = (id: string) => (world.store.task(id)?.verdicts ?? []).map(({ round, role, findings }) => `${round} ${role} ${findings.length}`).sort();
const staff = (role: OptionalRole, hired: boolean) => world.engine.staff(world.company.id, { role, hired });
const untilAborted = (request: RunRequest) =>
  new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted"))));

/** Plays the developer, who writes this file. */
const writes = (request: RunRequest, file: string, text = `${crypto.randomUUID()}\n`) =>
  isTurn(request, "submit_work")
    ? writeFile(join(request.cwd, file), text).then(() => call(request, "submit_work", { summary: "s", bubble: "b" })).then(() => ok())
    : undefined;
const finding = { what: "It's there twice.", where: "a.ts:1", how: "I read both.", instead: "Call the first one." };

// ---- A round -------------------------------------------------------------------

test("everybody looks at the same time, each in a folder of their own, and what they leave behind is gone", async () => {
  await create();
  const together = Promise.withResolvers<void>();
  const folders: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_review")) return;
    folders.push(request.cwd);
    expect(existsSync(join(request.cwd, "fake-work/card-1.txt"))).toBe(true);
    expect(world.store.task(id)!.status).toBe("qa");
    if (folders.length === 2) together.resolve();
    return (async () => {
      await writeFile(join(request.cwd, "left.txt"), "x");
      await together.promise;
      await call(request, "submit_review", { findings: [], looked: `All of it (${request.role}).`, unchecked: request.role === "qa" ? "A real phone." : undefined, bubble: "b" });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  const { report } = await world.needs(id, "approval");
  expect(new Set(folders).size).toBe(2);
  await until("their folders are gone", () => !folders.some((folder) => existsSync(folder)));
  expect((await world.engine.diff(id)).patch).not.toContain("left.txt");
  expect(rounds(id)).toEqual(["1 qa 0", "1 reviewer 0"]);

  for (const role of ["reviewer", "qa"] as const) {
    const [request] = turnsOf(role);
    expect(request).toMatchObject({ access: "test", resumeSessionId: null });
    for (const part of ["## Card 1: Add a thing", "## The developer's summary", "+Add a thing: card 1"]) expect(request!.prompt).toContain(part);
  }
  expect(report).toStartWith("**Add a thing** is ready.");
  const names = (["reviewer", "qa"] as const).map((role) => world.agent(role).name);
  for (const name of names) expect(report).toContain(name);
  expect(report).toContain("in one round");
  expect(report).toContain(`**${world.agent("qa").name} (QA Tester)** couldn't check:\n\nA real phone.`);
  expect(report).not.toContain("Still open");
});

test("only one finds something: the developer gets it, and only they look again, with what they said and the answer", async () => {
  await create();
  const { id } = world.add("Add a thing [fail-review]");
  const { report } = await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 qa 0", "1 reviewer 1", "2 reviewer 0"]);
  const [fix, ...more] = fixes();
  expect(more).toEqual([]);
  expect(fix!.prompt).toContain("The file says the same thing twice.");
  expect(fix!.prompt).toContain("**Instead:** Say it once.");
  const second = turnsOf("reviewer")[1]!;
  expect(second.resumeSessionId).toBeNull();
  expect(second.prompt).toContain("## What was found before");
  expect(second.prompt).toContain("The file says the same thing twice.");
  expect(second.prompt).toContain("## The developer's summary");
  expect(report).toContain("in 2 rounds");
});

test("the next round is only about what was done since the last one, and a change by the owner is about everything again", async () => {
  await create();
  let part = 0;
  world.script = (request) => {
    if (request.role === "reviewer") return call(request, "submit_review", { findings: part < 3 ? [finding] : [], looked: "l", bubble: "b" }).then(() => ok());
    return writes(request, `part-${part}.txt`)?.finally(() => part++);
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const seen = (request: RunRequest) => [0, 1, 2, 3].filter((part) => request.prompt.includes(`b/part-${part}.txt`));
  const [first, second, third] = turnsOf("reviewer");
  expect([first, second, third].map((request) => seen(request!))).toEqual([[0], [1], [2]]);
  expect(first!.prompt).toContain("## All changes on this card");
  for (const request of [second!, third!]) expect(request.prompt).toContain("## What was done since it was checked");

  await world.engine.requestChanges(id, "Make it blue.");
  await world.needs(id, "approval");
  const last = turnsOf("reviewer").at(-1)!;
  expect(last.prompt).toContain("## All changes on this card");
  expect(seen(last)).toEqual([0, 1, 2, 3]);
});

test("whoever starts late in the first round still checks the whole card, whatever a colleague has found", async () => {
  await create();
  world.engine.updateSettings({ maxConcurrentTurns: 1 });
  await world.needs(world.add("Add a thing [fail-review] [fail-qa]").id, "approval");
  for (const role of ["reviewer", "qa"] as const) {
    expect(turnsOf(role)[0]!.prompt).toContain("## All changes on this card");
    expect(turnsOf(role)[0]!.prompt).not.toContain("was checked before");
  }
});

test("the developer gets what everybody found at once, and those who found something hear of each other", async () => {
  await create();
  const { id } = world.add("Add a thing [fail-review] [fail-qa]");
  await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 qa 1", "1 reviewer 1", "2 qa 0", "2 reviewer 0"]);
  expect(fixes()).toHaveLength(1);
  for (const request of [fixes()[0]!, turnsOf("qa")[1]!, turnsOf("reviewer")[1]!]) {
    for (const what of ["The file says the same thing twice.", "the text is wrong"]) expect(request.prompt).toContain(what);
  }
});

test("a card that changes nothing but Markdown is only read by the Code Reviewer", async () => {
  await create();
  world.script = (request) => writes(request, "GUIDE.md");
  const { id } = world.add("Explain it");
  const { report } = await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 reviewer 0"]);
  expect(report).not.toContain(world.agent("qa").name);
});

test("a finding is refused unless it says everything", async () => {
  await create();
  const errors: string[] = [];
  world.script = (request) => {
    if (request.role !== "reviewer" || errors.length) return;
    return (async () => {
      for (const field of Object.keys(finding)) {
        await call(request, "submit_review", { findings: [{ ...finding, [field]: "" }], looked: "l", bubble: "b" }).catch((error) => errors.push(error.message));
      }
      await call(request, "submit_review", { findings: [], looked: "l", bubble: "b" });
      return ok();
    })();
  };
  await world.needs(world.add("Add a thing").id, "approval");
  expect(errors).toEqual(Object.keys(finding).map((field) => expect.stringContaining(field)));
});

test("the Code Reviewer hears about new vulnerabilities when the card changes a lockfile, or why not", async () => {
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
    world.script = (request) => writes(request, "bun.lock", lockfile);
    await world.needs(world.add("Add a package").id, "approval");
    return turnsOf("reviewer").at(-1)!.prompt;
  };
  try {
    process.env.PATH = `${bin}:${path}`;
    const found = await prompt('["old", "new"]');
    expect(found).toContain("This card changes `bun.lock`. Known vulnerabilities it adds: 1. These files had 1 before.\n\n- new 1.0: CVE-new, severity 9.8 of 10. Bad.");
    expect(found).not.toContain("CVE-old");
    for (const { prompt } of turnsOf("qa")) expect(prompt).not.toContain("vulnerabilities");

    // A second look hears of them only if the fix touched the lockfile again.
    for (const [file, expected] of [["a.txt", false], ["bun.lock", true]] as const) {
      const before = turnsOf("reviewer").length;
      let built = false;
      world.script = (request) => {
        if (request.role === "reviewer" && turnsOf("reviewer").length === before + 1) return call(request, "submit_review", { findings: [finding], looked: "l", bubble: "b" }).then(() => ok());
        const work = built ? writes(request, file, '["old", "new", "newer"]') : writes(request, "bun.lock", '["old", "new"]');
        if (work) built = true;
        return work;
      };
      await world.needs(world.add("Add a package").id, "approval");
      const [first, second] = turnsOf("reviewer").slice(before).map(({ prompt }) => prompt.includes("Known vulnerabilities"));
      expect([first, second]).toEqual([true, expected]);
    }
    expect(await prompt("broken")).toContain("were not scanned for known vulnerabilities: osv-scanner failed. The oven is cold.");
    process.env.PATH = join(world.root, "only-git");
    expect(await prompt("[]")).toContain("were not scanned for known vulnerabilities: osv-scanner isn't installed");
  } finally {
    process.env.PATH = path;
  }
});

// ---- Cut off and called off --------------------------------------------------

test("a restart in the middle of a round carries on with whoever wasn't done", async () => {
  await create();
  world.script = (request) => {
    if (request.role !== "qa") return;
    request.onSession("qa-session");
    return writeFile(join(request.cwd, "half.txt"), "x").then(() => untilAborted(request));
  };
  const { id } = world.add("Add a thing [fail-review]");
  await until("only QA isn't done", () => turnsOf("qa").length && rounds(id).length === 1);
  await until("the Code Reviewer's turn is over", () => world.engine.running.size === 1);
  let left = false;
  world.script = (request) => {
    if (request.role === "qa") left ||= existsSync(join(request.cwd, "half.txt"));
    return undefined;
  };
  await world.restart();
  await world.needs(id, "approval");
  expect(turnsOf("qa").map(({ resumeSessionId }) => resumeSessionId)).toEqual([null, "qa-session"]);
  expect(left).toBe(false);
  expect(rounds(id)).toEqual(["1 qa 0", "1 reviewer 1", "2 reviewer 0"]);
  expect((await world.engine.diff(id)).patch).not.toContain("half.txt");
});

test("two who finish at the same moment send the card on once", async () => {
  await create();
  const both = Promise.withResolvers<void>();
  let here = 0;
  world.script = (request) => {
    if (!isTurn(request, "submit_review") || request.prompt.includes("What was found before")) return;
    if (++here === 2) both.resolve();
    return both.promise.then(() => call(request, "submit_review", { findings: [finding], looked: "l", bubble: "b" })).then(() => ok());
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(fixes()).toHaveLength(1);
  expect(rounds(id)).toHaveLength(4);
});

test("cancelling in the middle of a round stops everybody and leaves nothing behind", async () => {
  await create();
  world.script = (request) => (isTurn(request, "submit_review") ? untilAborted(request) : undefined);
  const { id } = world.add("Add a thing");
  await until("both are looking", () => turnsOf("qa").length && turnsOf("reviewer").length);
  await world.engine.cancel(id);
  await world.quiet();
  expect(world.card(id)).toMatchObject({ column: "cancelled", needsYou: null });
  for (const role of ["qa", "reviewer"] as const) {
    expect(turnsOf(role)[0]!.signal.aborted).toBe(true);
    expect(world.agent(role).activity.state).toBe("idle");
    await until("their folder is gone", () => !existsSync(turnsOf(role)[0]!.cwd));
  }
  expect(await ownerGit(world.repo, "for-each-ref", "--format=%(refname:short)", "refs/heads")).toBe("main");
});

test("a checker who can't finish holds the card until the owner tries again, and the others' work stays", async () => {
  await create();
  world.script = (request) => (request.role === "qa" ? Promise.resolve(ok()) : undefined);
  const { id } = world.add("Add a thing [fail-review]");
  await world.needs(id, "failed");
  await until("the Code Reviewer is done", () => rounds(id).length === 1);
  await world.quiet();
  expect(jobs(id)).not.toContain("dev.fix");
  world.script = () => undefined;
  world.engine.retry(id);
  await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 qa 0", "1 reviewer 1", "2 reviewer 0"]);
});

// ---- Hiring and letting go ---------------------------------------------------

test("people are hired and let go, and it's the same person who comes back", async () => {
  await create();
  const roles = world.store.agents(world.company.id).map(({ role }) => role);
  expect(roles.toSorted()).toEqual(["janitor", "pm", "qa", "reviewer", "senior_dev", "senior_dev", "uiux"]);
  for (const role of ["senior_dev", "reviewer"] as const) expect(world.agent(role)).toMatchObject({ model: "claude-opus-5-6", effort: "high" });
  expect(world.agent("qa")).toMatchObject({ model: "claude-sonnet-5-6", effort: "high" });
  expect(world.agent("uiux")).toMatchObject({ model: "claude-opus-5-6", effort: "medium" });
  const reviewer = world.agent("reviewer");

  const seq = world.store.lastSeq();
  expect(staff("reviewer", true)).toEqual(reviewer);
  expect(world.store.lastSeq()).toBe(seq);
  expect(staff("reviewer", false)).toMatchObject({ id: reviewer.id, away: true });
  expect(staff("reviewer", false)).toMatchObject({ id: reviewer.id, away: true });
  expect(world.engine.snapshot(world.company.id).agents).toHaveLength(7);
  expect(staff("reviewer", true)).toMatchObject({ id: reviewer.id, name: reviewer.name, away: false });
});

test("people who are away get no jobs, and nobody hears of them", async () => {
  await create();
  const { name } = staff("reviewer", false);
  world.script = (request) => (request.role === "senior_dev" && request.prompt.includes("Only words") ? writes(request, "GUIDE.md") : undefined);
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 qa 0"]);
  for (const { systemPrompt, prompt } of world.requests) expect(systemPrompt + prompt).not.toContain(`${name} (`);

  // Nobody is left to read this one.
  const words = world.add("Only words").id;
  expect((await world.needs(words, "approval")).report).toContain("Nobody but the developer checked it.");
  expect(rounds(words)).toEqual([]);
});

test.each(["in the middle of their turn", "after it failed", "while it is still queued"])("letting a checker go %s lets the round go on without them", async (when) => {
  await create();
  let turn: RunRequest | undefined;
  const isQueued = when === "while it is still queued";
  world.script = (request) => {
    if (request.role !== "reviewer") return;
    turn = request;
    return when === "after it failed" ? Promise.resolve(ok()) : untilAborted(request);
  };
  if (isQueued) {
    // Everything that comes after the developer's turn has to wait.
    world.script = (request) => {
      if (isTurn(request, "submit_work")) void world.engine.updateCompany(world.company.id, { paused: true });
      return undefined;
    };
  }
  const { id } = world.add("Add a thing");
  if (when === "after it failed") await world.needs(id, "failed");
  else await until("they are up next", () => (isQueued ? jobs(id).includes("reviewer.review") : turn));
  staff("reviewer", false);
  if (isQueued) {
    expect(turnsOf("reviewer")).toEqual([]);
    await world.engine.updateCompany(world.company.id, { paused: false });
  }
  if (when === "in the middle of their turn") {
    expect(turn!.signal.aborted).toBe(true);
    await expect(call(turn!, "submit_review", { findings: [finding], looked: "l", bubble: "b" })).rejects.toThrow("already over");
  }
  await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 qa 0"]);
  expect(world.agent("reviewer").activity.state).toBe("idle");
});

// ---- Cards from before one developer built all of a card -------------------------

/** Puts a card in the store as the last version left it, with two tasks, and starts the server again. */
async function fromBefore(column: "approval" | "in_progress" | "done") {
  const architect = { ...world.agent("senior_dev"), id: crypto.randomUUID(), role: "architect" as const, name: "Anselm" };
  world.store.putAgent(architect);
  await world.engine.updateCompany(world.company.id, { paused: true });
  const card = world.add("An old card");
  const branch = "compainy/card-1";
  await ownerGit(world.repo, "branch", branch);
  const path = join(world.root, "old");
  await ownerGit(world.repo, "worktree", "add", "--quiet", path, branch);
  await writeFile(join(path, "old.txt"), "Old work\n");
  await ownerGit(path, "add", ".");
  await ownerGit(path, "commit", "--quiet", "-m", "Old");
  await ownerGit(world.repo, "worktree", "remove", path);
  world.store.updateCard(card.id, {
    column, branch, requirements: "R", design: "D", report: column === "in_progress" ? null : "The old report", security: "**Nothing blocking found.**",
  });
  const task = (number: number, status: Task["status"]): Task => ({
    id: crypto.randomUUID(), companyId: world.company.id, cardId: card.id, number, title: `Part ${number}`, description: "Do it", acceptance: ["It works"], assigneeId: world.agent("senior_dev").id,
    status, branch: null, qaFailures: 1, reviewRounds: 1, review: "**Approved.**", qaReport: "Works.", summary: "Done.", createdAt: 1, updatedAt: 1,
  });
  world.store.putTask(task(1, "merged"));
  world.store.putTask(task(2, column === "in_progress" ? "qa" : "merged"));
  if (column === "in_progress") world.engine.enqueue({ kind: "architect.sign_off" as never, agentId: architect.id, cardId: card.id });
  world.store.putCompany({ ...world.engine.company(world.company.id), paused: false });
  await world.restart();
  return { id: card.id, architect };
}

test("a card in the middle of the old steps starts again, and its Architect is away", async () => {
  await create();
  const { id, architect } = await fromBefore("in_progress");
  const card = await world.needs(id, "approval");
  expect(world.store.agent(architect.id)!.away).toBe(true);
  expect(world.requests.map(({ role }) => role)).not.toContain("architect");
  expect(card).toMatchObject({ requirements: null, design: null, security: null });
  const log = world.store.events(world.company.id, 0, 1000).flatMap(({ body }) => (body.type === "log" ? [body.text] : []));
  expect(log).toContainEqual(expect.stringContaining("Card 1 starts again from the inbox"));
  expect(world.store.tasks(id).find((task) => task.id === id)).toMatchObject({ number: 3, status: "merged" });
  expect((await world.engine.diff(id)).patch).not.toContain("old.txt");
  // Once is enough.
  await world.restart();
  expect(world.card(id).column).toBe("approval");
});

test("an old card that waits for approval can be approved or changed, and keeps what was said about it", async () => {
  await create();
  const { id } = await fromBefore("approval");
  expect(world.card(id)).toMatchObject({ column: "approval", design: "D", report: "The old report" });
  expect(world.store.tasks(id)).toMatchObject([{ title: "Part 1", qaReport: "Works.", review: "**Approved.**" }, { title: "Part 2" }]);
  expect((await world.engine.diff(id)).patch).toContain("old.txt");

  await world.engine.requestChanges(id, "Make it blue");
  await until("somebody is at it", () => world.card(id).needsYou === null);
  const { report } = await world.needs(id, "approval");
  expect(world.requests[0]).toMatchObject({ role: "senior_dev" });
  expect(world.requests[0]!.prompt).toContain("Make it blue");
  expect(report).toContain("is ready");
  expect(world.store.tasks(id)).toMatchObject([{ title: "Part 1" }, { title: "Part 2" }, { id, status: "merged" }]);
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("old.txt");
  expect(patch).toContain("fake-work/");
  expect((await world.engine.approve(id)).column).toBe("done");
});

test("a finished old card stays as it is", async () => {
  await create();
  const { id } = await fromBefore("done");
  await Bun.sleep(50);
  expect(world.card(id)).toMatchObject({ column: "done", design: "D", report: "The old report", security: "**Nothing blocking found.**" });
  expect(world.store.tasks(id)).toHaveLength(2);
  expect(world.requests).toEqual([]);
});

test("a company from before there were optional roles works as it is", async () => {
  await create();
  const company = { ...world.company, id: crypto.randomUUID() };
  world.store.putCompany(company);
  for (const agent of world.store.agents(world.company.id)) {
    if (!OPTIONAL_ROLES.some((role) => role === agent.role)) world.store.putAgent({ ...agent, id: crypto.randomUUID(), companyId: company.id });
  }
  world.company = company;
  expect(() => staff("reviewer", false)).toThrow("Nobody has that job here");
  const { id } = world.add("One");
  await world.needs(id, "approval");
  expect(rounds(id)).toEqual(["1 qa 0"]);

  expect(staff("reviewer", true)).toMatchObject({ model: "claude-opus-5-6", effort: "high", away: false });
  staff("uiux", true);
  expect(new Set(world.store.agents(company.id).map(({ name }) => name)).size).toBe(6);
});
