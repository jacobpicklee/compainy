// Data from when there were an Architect, a Junior Developer, InfoSec, Muse, the Coach and ideas.
import { Database } from "bun:sqlite";
import { afterEach, expect, setDefaultTimeout, test } from "bun:test";
import { join } from "node:path";
import { FORMER_ROLES, type Agent, type Role, type Task, type Verdict } from "../../shared/types.ts";
import { fromSnapshot } from "../../web/lib/state.ts";
import { roomOf } from "../../web/lib/room.ts";
import type { RunRequest, RunResult } from "../runner/types.ts";
import { ok, ownerGit, until, World } from "./testing.ts";

setDefaultTimeout(40_000);

let world: World;
afterEach(() => world.destroy());

test("whoever has a former role is away, nobody waits for them, and old cards read as before", async () => {
  world = await World.create();
  const { company } = world;
  const theirs = Object.fromEntries(FORMER_ROLES.map((role) => [role, { ...world.agent("senior_dev"), id: role, role, name: `Old ${role}` }])) as Record<(typeof FORMER_ROLES)[number], Agent>;
  const isLooking = (request: RunRequest, role: Role) => request.role === role && request.tools.some(({ name }) => name === "submit_review");

  // QA is at work on two cards. On the first, InfoSec is too. On the second, only InfoSec is left.
  world.script = (request) => (isLooking(request, "qa") ? new Promise<RunResult>((resolve) => request.signal.addEventListener("abort", () => resolve(ok("aborted")))) : undefined);
  const ids = [world.add("Both are looking").id, world.add("Only InfoSec is left").id] as const;
  const openCheck = (id: string) => world.store.cardJobs(id).find(({ kind, state }) => kind === "qa.test" && state !== "done");
  await until("only QA isn't done", () => ids.every((id) => openCheck(id) && world.store.task(id)?.verdicts?.length === 1));
  const { store } = world;
  await world.engine.updateCompany(company.id, { paused: true });
  const old = world.add("From long ago").id;
  await world.engine.stop();

  for (const agent of Object.values(theirs)) store.putAgent(agent);
  const infosec = { agentId: theirs.infosec.id, kind: "infosec.check" as never };
  store.updateJob(openCheck(ids[1])!.id, infosec);
  world.engine.enqueue({ ...infosec, cardId: ids[0], data: openCheck(ids[0])!.data });
  // And what belongs to no card, or to one that's over.
  for (const [role, kind] of [["muse", "chat"], ["muse", "ideas"], ["coach", "coaching"], ["architect", "architect.sign_off"], ["junior_dev", "dev.fix"]] as const) {
    world.engine.enqueue({ agentId: theirs[role].id, kind: kind as never, cardId: old });
  }
  const verdict = (role: Verdict["role"], what?: string): Verdict => ({ round: 1, role, agentId: role, findings: what ? [{ what, where: "a.ts:1", how: "I tried it.", instead: "Ask who it is." }] : [], looked: "All of it.", unchecked: null, at: 1 });
  const task: Task = {
    id: crypto.randomUUID(), companyId: company.id, cardId: old, number: 1, title: "Part 1", description: "Do it", acceptance: ["It works"], assigneeId: theirs.junior_dev.id,
    status: "merged", review: "**Approved.**", qaReport: "Works.", summary: "Done.", verdicts: [verdict("infosec", "Anybody can sign in.")], createdAt: 1, updatedAt: 1,
  };
  store.putTask(task);
  const read = { column: "done", requirements: "R", design: "D", security: "**Nothing blocking found.**", report: "The old report" } as const;
  store.updateCard(old, read);
  const idea = { id: "i1", companyId: company.id, number: 1, title: "A postcard", body: "B", status: "open", reason: null, cardId: null, createdAt: 1, updatedAt: 1 };
  store.emit(company.id, { type: "idea.updated", idea } as never);
  const seq = store.lastSeq();
  await world.crash();
  const db = new Database(join(world.home, "compainy.db"));
  db.run("CREATE TABLE ideas (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL)");
  db.run("INSERT INTO ideas (id, data) VALUES ('i1', ?)", [JSON.stringify(idea)]);
  db.run("UPDATE companies SET data = json_set(data, '$.paused', json('false'))");
  db.close();

  world.script = () => undefined;
  world.requests.length = 0;
  await world.boot();
  const [both, last] = await Promise.all(ids.map((id) => world.needs(id, "approval")));
  expect([both!.column, last!.column]).toEqual(["approval", "approval"]);
  expect(ids.map((id) => world.store.task(id)!.verdicts!.map(({ role }) => role).sort())).toEqual([["qa", "reviewer"], ["reviewer"]]);
  await world.quiet();

  for (const { id } of Object.values(theirs)) expect(world.store.agent(id)).toMatchObject({ away: true, activity: { state: "idle" } });
  for (const id of [...ids, old]) for (const { state } of world.store.cardJobs(id)) expect(["done", "cancelled"]).toContain(state);
  expect(world.requests.map(({ role }) => role)).toEqual(["qa"]);
  expect(world.store.card(old)).toMatchObject({ ...read, needsYou: null });
  expect(world.store.tasks(old)).toEqual([task]);
  const snapshot = world.engine.snapshot(company.id);
  expect(roomOf(fromSnapshot(snapshot), world.now).team.map(({ role }) => role)).toEqual(["pm", "senior_dev", "senior_dev", "qa", "reviewer", "uiux", "janitor"]);
  expect(() => world.engine.sendMessage(old, { to: theirs.architect.id, body: "Hi" })).toThrow("You can write to the Project Manager");
  // Nothing was thrown away, and a second start changes nothing.
  expect(world.store.events(company.id, seq - 1, 1)).toMatchObject([{ body: { type: "idea.updated" } }]);
  const now = world.store.lastSeq();
  await world.restart();
  await Bun.sleep(50);
  expect(world.store.lastSeq()).toBe(now);
  await world.crash();
  const after = new Database(join(world.home, "compainy.db"));
  expect(after.query("SELECT id FROM ideas").all()).toEqual([{ id: "i1" }]);
  after.close();
  await world.boot();
});

test("an old card that has been approved keeps its work when the server restarts before the merge", async () => {
  world = await World.create();
  await world.engine.updateCompany(world.company.id, { settings: { checkCommand: "scripts/check.sh" } });
  const [one, two] = [world.add("One").id, world.add("Two").id];
  await Promise.all([one, two].map((id) => world.needs(id, "approval")));
  // The second is from when a card had several tasks, none of them with the card's id.
  const task = world.store.task(two)!;
  world.store.putTask({ ...task, id: crypto.randomUUID(), title: "Part 1" });
  await world.crash();
  const db = new Database(join(world.home, "compainy.db"));
  db.run("DELETE FROM tasks WHERE id = ?", [two]);
  db.close();
  await world.boot();

  await world.engine.approve(one);
  world.command = ({ signal }) => new Promise((resolve) => signal.addEventListener("abort", () => resolve({ outcome: "aborted", output: "" })));
  world.requests.length = 0;
  await world.engine.approve(two);
  const work = await ownerGit(world.repo, "rev-parse", world.card(two).branch!);
  await until("it's being checked", () => world.card(two).checking);
  world.command = async () => ({ outcome: "passed", output: "" });
  await world.restart();
  await world.inColumn(two, "done");
  expect(world.requests).toHaveLength(0);
  expect(await ownerGit(world.repo, "branch", "--contains", work)).toContain("main");
});
