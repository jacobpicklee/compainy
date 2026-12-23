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
const designWith = (tasks: object[]) => ({ design: "D", bubble: "b", tasks });
const taskInput = (title: string, dependsOn: number[] = [], assignee = "senior") => ({
  title, description: "Do it", acceptance: ["It works"], assignee, dependsOn,
});

// ---- The whole way ---------------------------------------------------------

test("a card goes from the inbox to the owner's main branch, and nothing is left behind", async () => {
  await create();
  const { id } = world.add("Add a thing");
  const waiting = await world.needs(id, "approval");
  expect(waiting.column).toBe("approval");
  expect(waiting.report).toContain("Add a thing");
  expect(existsSync(join(world.repo, "fake-work"))).toBe(false);
  expect((await world.engine.diff(id)).patch).toContain("fake-work/");

  const tasks = world.store.tasks(id);
  expect(tasks.map((task) => task.status)).toEqual(["merged", "merged"]);
  expect((await world.engine.approve(id)).column).toBe("done");
  await world.quiet();

  // The owner was on main with a clean checkout, so the work is there now.
  expect(existsSync(join(world.repo, "fake-work"))).toBe(true);
  expect(existsSync(join(world.repo, "qa-scratch.txt"))).toBe(false);
  expect(await ownerGit(world.repo, "status", "--porcelain")).toBe("");
  expect(await branches()).toBe("main");
  expect((await ownerGit(world.repo, "worktree", "list")).split("\n")).toHaveLength(1);
  expect((await world.engine.diff(id)).patch).toContain("fake-work/");

  const report = world.store.cardMessages(id).filter((message) => message.kind === "report" && message.to === world.agent("architect").id);
  expect(report).toHaveLength(2);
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

/** A company whose deploy copies the files in its checkout, unless `broken` is there. Not .git, where the server may be tidying up. */
async function createDeploying(options?: Partial<EngineOptions>) {
  await create(options);
  await writeFile(
    join(world.root, "deploy.sh"),
    `echo x >> "$1/runs"; if [ -e "$1/broken" ]; then echo "Warming up"; printf '\\033[31mThe oven is cold.\\033[0m\\n'; exit 3; fi; while [ -e "$1/slow" ]; do sleep 0.05; done; rm -rf "$1/live"; mkdir "$1/live"; cp -R ./* "$1/live"\n`,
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
  expect(world.engine.cancel(id)).rejects.toThrow("merged already");

  // It waits for the owner, not for the next start.
  await world.restart();
  await Bun.sleep(100);
  expect(await deploysRun()).toBe(1);
  await rm(at("broken"));
  expect(world.engine.retry(id).needsYou).toBeNull();
  expect(await world.inColumn(id, "done")).toMatchObject({ deployed: true });
  expect(() => world.engine.retry(id)).toThrow("Nothing on this card has failed");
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
  const { id } = world.add("One");
  await world.needs(id, "approval");
  const two = world.add("Two").id;
  await world.needs(two, "approval");
  await writeFile(at("slow"), "");
  await world.engine.approve(id);
  await until("it runs", () => existsSync(at("runs")));
  expect(world.engine.approve(two)).rejects.toThrow("being deployed right now");

  const turns = world.requests.length;
  world.add("Three");
  await Bun.sleep(150);
  expect(world.requests).toHaveLength(turns);

  await world.restart();
  await until("it runs again", () => readFileSync(at("runs"), "utf8").length === 4);
  await rm(at("slow"));
  await world.inColumn(id, "done");
  // Both made the same files, so this conflicts. It isn't approved again by itself.
  expect((await world.engine.approve(two)).column).toBe("in_progress");
  await world.needs(two, "approval");
  expect((await world.engine.approve(two)).column).toBe("deploying");
  await world.inColumn(two, "done");
});

test("nothing is deployed without the owner's approval", async () => {
  await createDeploying();
  const { id } = world.company;
  expect(world.engine.updateCompany(id, { settings: { autoMerge: true } })).rejects.toThrow("needs your approval");
  await world.engine.updateCompany(id, { settings: { deployCommand: "" } });
  await world.engine.updateCompany(id, { settings: { autoMerge: true } });
  expect(world.engine.updateCompany(id, { settings: { deployCommand: "true" } })).rejects.toThrow("needs your approval");
});

test("what QA leaves behind after a failure isn't handed in by the developer", async () => {
  await create();
  const { id } = world.add("Add a thing [fail-qa]");
  await world.needs(id, "approval");
  const { patch } = await world.engine.diff(id);
  expect(patch).toContain("fake-work/");
  expect(patch).not.toContain("qa-scratch.txt");
});

test("changes the owner asks for add tasks and keep the merged ones", async () => {
  await create();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  world.engine.requestChanges(id, "Make it blue");
  expect(world.card(id)).toMatchObject({ column: "design", needsYou: null });
  await world.needs(id, "approval");
  expect(world.store.tasks(id).map((task) => [task.number, task.status])).toEqual([1, 2, 3, 4].map((n) => [n, "merged"]));
  expect(world.requests.some((request) => request.prompt.includes("Make it blue"))).toBe(true);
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

test("an answer that comes before the asking turn has ended isn't lost", async () => {
  await create();
  let asked = false;
  world.script = (request) => {
    if (!isTurn(request, "submit_requirements") || asked) return;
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

test("developers ask the Architect, and after five questions have to decide", async () => {
  await create();
  let refused = "";
  world.script = (request) => {
    if (!isTurn(request, "submit_work") || refused) return;
    return (async () => {
      request.onSession(request.resumeSessionId ?? "dev");
      await call(request, "ask_architect", { question: "And now?", bubble: "b" }).catch((error) => (refused = error.message));
      if (refused) {
        await writeFile(join(request.cwd, "x.txt"), "x");
        await call(request, "submit_work", { summary: "s", bubble: "b" });
      }
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(refused).toContain("limit");
  const answers = world.store.cardMessages(id).filter((message) => message.kind === "answer");
  expect(answers).toHaveLength(5);
});

test("the owner can write about a finished card, whose folder is gone", async () => {
  await create();
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  await world.engine.approve(id);
  await world.quiet();
  const sent = world.engine.sendMessage(id, { to: world.agent("architect").id, body: "Why like this?" });
  await until("the Architect replied", () => world.store.cardMessages(id).some((message) => message.replyTo === sent.id));
  await world.quiet();
  expect(await branches()).toBe("main");
  expect(() => world.engine.sendMessage(id, { to: world.agent("qa").id, body: "Hi" })).toThrow("Project Manager or the Architect");
});

// ---- Limits end with the owner ---------------------------------------------

test("QA failures go to the Architect, then to the owner, whose answer starts another round", async () => {
  await create();
  const { id } = world.add("Add a thing [fail-qa-forever]");
  const stuck = await world.needs(id, "stuck");
  const task = world.store.tasks(id)[0]!;
  expect(task).toMatchObject({ qaFailures: 3, escalations: 2, status: "changes_requested" });
  const count = (job: string) => world.store.recentTurns(world.company.id, 200).filter((turn) => turn.job === job).length;
  expect([count("qa.test"), count("architect.escalation")]).toEqual([6, 1]);
  // QA's latest report and the summary it is about have sections of their own.
  const rewrite = world.requests.find((request) => isTurn(request, "revise_task"))!.prompt;
  const tries = rewrite.split("## Earlier tries")[1]!.split("\n## ")[0]!;
  expect([tries.split("Wrote the file and checked it.").length - 1, tries.split("the text is wrong").length - 1]).toEqual([2, 2]);
  await world.quiet();

  world.engine.sendMessage(id, { to: world.agent("architect").id, body: "Skip the hard part", replyTo: stuck.needsYou!.messageId! });
  const before = world.requests.length;
  await until("the task failed again", () => world.card(id).needsYou?.messageId !== stuck.needsYou!.messageId && world.card(id).needsYou);
  expect(world.requests[before]!.prompt).toContain("Skip the hard part");
  expect(world.card(id).needsYou!.reason).toBe("stuck");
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
    if (!isTurn(request, "sign_off") || failures) return;
    failures++;
    const result = ok("error");
    return Promise.resolve({ ...result, usage: { ...result.usage, outputTokens: 0 } });
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const [first, second] = world.requests.filter((request) => isTurn(request, "sign_off"));
  expect(first!.resumeSessionId).not.toBeNull();
  expect(second!.resumeSessionId).toBeNull();
  expect(second!.prompt).toContain("## Requirements");
});

test("a session the runner gives up on isn't used again", async () => {
  await create();
  let declined = false;
  world.script = (request) => {
    if (!isTurn(request, "sign_off") || declined) return;
    declined = true;
    request.onSession(request.resumeSessionId!);
    return Promise.resolve(ok("error")); // with a null session id, though the agent said something
  };
  await world.needs(world.add("Add a thing").id, "approval");
  expect(world.requests.filter((request) => isTurn(request, "sign_off"))[1]!.resumeSessionId).toBeNull();
});

test("the Architect can't keep adding tasks at sign-off without asking the owner", async () => {
  await create();
  let refusal = "";
  world.script = (request) => {
    if (!isTurn(request, "sign_off")) return;
    return (async () => {
      const more = { approved: false, notes: "n", bubble: "b", tasks: [taskInput("More")] };
      await call(request, "sign_off", more).catch(async (error) => {
        refusal = error.message;
        await call(request, "ask_owner", { question: "Go on?", bubble: "b" });
      });
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "question");
  expect(refusal).toContain("ask_owner");
  expect(world.store.tasks(id)).toHaveLength(4);
});

test("a turn that stops responding is ended and reported", async () => {
  await create({ silenceMs: 50 });
  world.script = (request) => (isTurn(request, "submit_requirements") ? untilAborted(request) : undefined);
  const card = await world.needs(world.add("Add a thing").id, "failed");
  expect(card.needsYou!.text).toContain("stopped responding");
});

test("a turn that goes on after its final tool call is ended, and the result counts", async () => {
  await create({ graceMs: 20 });
  world.script = (request) => {
    if (!isTurn(request, "submit_requirements")) return;
    return call(request, "submit_requirements", { requirements: "R", bubble: "b" }).then(() => untilAborted(request));
  };
  await world.needs(world.add("Add a thing").id, "approval");
});

// ---- Scheduling ------------------------------------------------------------

test("tasks wait for what they depend on and build on it", async () => {
  await create();
  const started: string[] = [];
  world.script = (request) => {
    if (isTurn(request, "submit_design")) {
      return call(request, "submit_design", designWith([taskInput("One"), taskInput("Two", [1], "junior"), taskInput("Three", [1, 2])])).then(() => ok());
    }
    if (!isTurn(request, "submit_work")) return;
    const title = request.prompt.match(/## Task \d: (\w+)/)![1]!;
    started.push(title);
    return (async () => {
      const log = join(request.cwd, "log.txt");
      const before = await readFile(log, "utf8").catch(() => "");
      expect(before.split("\n").filter(Boolean)).toEqual(started.slice(0, -1));
      await writeFile(log, `${before}${title}\n`);
      await call(request, "submit_work", { summary: "s", bubble: "b" });
      return ok();
    })();
  };
  await world.needs(world.add("Add a thing").id, "approval");
  expect(started).toEqual(["One", "Two", "Three"]);
});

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
  await world.inColumn(id, "design");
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
  await world.inColumn(id, "design");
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
  expect(world.requests[before]!.prompt).toContain("## Task 1");
  expect((await world.engine.diff(id)).patch).toContain("half done");
  expect(world.store.openTurns()).toHaveLength(0);
});

test("a crash between an agent's result and the next step repeats only the step", async () => {
  await create();
  world.script = (request) => {
    if (!isTurn(request, "submit_design")) return;
    return call(request, "submit_design", designWith([taskInput("One")])).then(() => untilAborted(request));
  };
  const { id } = world.add("Add a thing");
  await until("the design is stored", () => world.store.tasks(id).length);
  await world.restart();
  await world.needs(id, "approval");
  expect(world.store.tasks(id)).toHaveLength(1);
  const jobs = world.store.recentTurns(world.company.id, 50).map((turn) => turn.job);
  expect(jobs).toEqual(["pm.review", "architect.design", "dev.work", "reviewer.review", "qa.test", "architect.sign_off", "infosec.check", "pm.wrap_up"]);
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
  await expect(call(turn!, "ask_architect", { question: "q", bubble: "b" })).rejects.toThrow("cancelled");
  await world.quiet();
  expect(await branches()).toBe("main");
  expect(existsSync(turn!.cwd)).toBe(false);
  expect(world.store.agent(world.agent("senior_dev").id)!.activity.state).toBe("idle");
  // The team is free for the next card.
  world.script = () => undefined;
  await world.needs(world.add("Another").id, "approval");
});

test("a design with broken references is refused with a way to fix it, and stores nothing", async () => {
  await create();
  const errors: string[] = [];
  world.script = (request) => {
    if (!isTurn(request, "submit_design")) return;
    return (async () => {
      for (const tasks of [[taskInput("One", [2]), taskInput("Two")], [taskInput("One", [7])], [], Array(9).fill(taskInput("Many"))]) {
        await call(request, "submit_design", designWith(tasks)).catch((error) => errors.push(error.message));
      }
      expect(world.store.tasks(id)).toHaveLength(0);
      await call(request, "submit_design", designWith([taskInput("One")]));
      await call(request, "submit_design", designWith([taskInput("Again")])).catch((error) => errors.push(error.message));
      return ok();
    })();
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  expect(errors).toHaveLength(5);
  expect(errors[0]).toContain("in the order they can be built");
  expect(errors[1]).toContain("doesn't exist");
  expect(world.store.tasks(id).map((task) => task.title)).toEqual(["One"]);
});

// ---- Git around the workflow -----------------------------------------------

test("two tasks that conflict are sorted out by the developer, with both changes kept", async () => {
  await create();
  const { id } = world.add("Add a thing [conflict]");
  await world.needs(id, "approval");
  await world.engine.approve(id);
  const text = await readFile(join(world.repo, "fake-work/shared.txt"), "utf8");
  expect(text).toContain("task 1");
  expect(text).toContain("task 2");
  expect(text).not.toContain("<<<<");
  expect(world.requests.some((request) => request.prompt.includes("conflicts with other work"))).toBe(true);
});

test("main moving in a conflicting way becomes a task, and approval works afterwards", async () => {
  await create();
  const { id } = world.add("Add a thing [conflict]");
  await world.needs(id, "approval");
  await Bun.write(join(world.repo, "fake-work/shared.txt"), "The owner's own line\n");
  await ownerGit(world.repo, "add", ".");
  await ownerGit(world.repo, "commit", "--quiet", "-m", "Mine");
  const tip = await ownerGit(world.repo, "rev-parse", "main");

  expect((await world.engine.approve(id)).column).toBe("in_progress");
  expect(await ownerGit(world.repo, "rev-parse", "main")).toBe(tip);
  expect(await ownerGit(world.repo, "status", "--porcelain")).toBe("");
  await world.needs(id, "approval");
  expect((await world.engine.approve(id)).column).toBe("done");
  const text = await readFile(join(world.repo, "fake-work/shared.txt"), "utf8");
  expect(text).toContain("The owner's own line");
  expect(text).toContain("task 1");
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
  await writeFile(join(world.repo, "FAKE-NOTES.md"), "private\n");
  await expect(world.engine.approve(id)).rejects.toThrow("nothing was merged");
  expect(await readFile(join(world.repo, "FAKE-NOTES.md"), "utf8")).toBe("private\n");

  await rm(join(world.repo, "FAKE-NOTES.md"));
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
  expect(seen).toEqual(["compiled true true", "compiled true true"]);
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
  world.script = (request) => (isTurn(request, "submit_requirements") ? untilAborted(request) : undefined);
  const first = world.add("Slow");
  const { id } = world.add("Add a thing");
  world.engine.sendMessage(id, { to: world.agent("architect").id, body: "Hello?" });
  await until("the Architect replied", () => world.card(id).branch && world.store.cardMessages(id).length === 2 && world.engine.running.size === 1);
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
  world.script = (request) => (isTurn(request, "submit_requirements") ? untilAborted(request) : undefined);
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
  expect(world.requests.some((request) => isTurn(request, "submit_requirements") && request.prompt.includes("Only signed-in people"))).toBe(true);
  expect(world.requests.findLast((request) => isTurn(request, "create_card"))!.tools.map(({ name }) => name)).not.toContain("approve");
  await acts("request_changes", { card: 1, changes: "Make it blue" });
  await world.needs(id, "approval");
  expect(world.requests.some((request) => isTurn(request, "submit_design") && request.prompt.includes("Make it blue"))).toBe(true);
  await acts("cancel_card", { card: 1 });
  expect(world.card(id).column).toBe("cancelled");
  await world.quiet();
  expect(await branches()).toBe("main");
  expect((await ownerGit(world.repo, "worktree", "list")).split("\n")).toHaveLength(1);
});

test("a message about a card is answered with its branch at hand, and the PM remembers it for the report", async () => {
  await create();
  let seen = false;
  world.script = (request) => {
    if (isTurn(request, "create_card")) seen = existsSync(join(request.cwd, "fake-work"));
    return undefined;
  };
  const { id } = world.add("Add a thing");
  await world.needs(id, "approval");
  const sent = world.engine.sendMessage(id, { to: world.agent("pm").id, body: "Mention the colour" });
  expect(await until("the PM answered", () => answersTo(sent.id)[0])).toMatchObject({ cardId: id });
  expect(seen).toBe(true);
  world.engine.requestChanges(id, "Make it blue");
  await world.needs(id, "approval");
  expect(world.requests.findLast((request) => isTurn(request, "submit_report"))!.prompt).toContain("The owner: Mention the colour");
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
