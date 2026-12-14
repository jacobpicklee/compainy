// What happens after an agent finished a job. Git steps come first and can be
// repeated; then one transaction closes the job and moves the work on. If the
// process dies in between, the whole step runs again after the restart.
import { existsSync } from "node:fs";
import type { Job } from "../store.ts";
import type { Task } from "../../shared/types.ts";
import { messageOf, Refusal } from "../errors.ts";
import { type Engine, newMessage } from "./index.ts";
import { MAX_AUTO_CONFLICTS, MAX_REVIEW_ROUNDS } from "./limits.ts";

export async function finishJob(engine: Engine, { id }: Job): Promise<void> {
  const { store } = engine;
  const companyId = store.job(id)!.companyId;
  await engine.repo(companyId).lock(async () => {
    const job = store.job(id);
    if (engine.isStopped || job?.state !== "running" || !job.result) return;
    const { cardId, result } = job;
    const done = () => store.updateJob(id, { state: result.type === "skipped" ? "cancelled" : "done" });

    if (result.type === "asked") {
      store.tx(() => {
        const question = store.message(job.waitingOn!)!;
        const answer = question.answeredAt && store.cardMessages(cardId).find((message) => message.replyTo === question.id);
        if (answer) engine.resumeWithAnswer(job, answer.id);
        else store.updateJob(id, { state: "waiting", result: null });
      });
      return;
    }

    switch (job.kind) {
      case "pm.review":
        store.tx(() => {
          done();
          store.updateCard(cardId, { column: "design" });
          const uiux = result.type === "submitted" && result.mockup && engine.hired(companyId, "uiux");
          if (result.type === "submitted" && result.bug) engine.enqueue({ kind: "qa.reproduce", agentId: engine.byRole(companyId, "qa").id, cardId });
          else if (uiux) engine.enqueue({ kind: "uiux.mockup", agentId: uiux.id, cardId });
          else toDesign(engine, job);
        });
        return;

      case "uiux.mockup":
      case "qa.reproduce":
        await putBack(engine, companyId, engine.cardPath(engine.card(cardId)));
        store.tx(() => {
          done();
          toDesign(engine, job);
        });
        return;

      case "architect.design":
        store.tx(() => {
          done();
          startNewTasks(engine, cardId);
        });
        return;

      case "architect.sign_off": {
        const changesCode = await engine.changesCode(engine.card(cardId), null);
        store.tx(() => {
          done();
          if (startNewTasks(engine, cardId)) return;
          const infosec = changesCode && engine.hired(companyId, "infosec");
          if (infosec) engine.enqueue({ kind: "infosec.check", agentId: infosec.id, cardId });
          else toReport(engine, job);
        });
        return;
      }

      case "infosec.check":
        await putBack(engine, companyId, engine.cardPath(engine.card(cardId)));
        store.tx(() => {
          done();
          if (!startNewTasks(engine, cardId)) toReport(engine, job);
        });
        return;

      case "architect.escalation":
        store.tx(() => {
          done();
          const task = store.task(job.taskId!)!;
          engine.enqueue({ kind: "dev.fix", agentId: task.assigneeId, cardId, taskId: task.id, data: { revised: true } });
        });
        return;

      case "architect.settle":
        store.tx(() => {
          done();
          if (result.type !== "settled" || result.changes === null) return toQa(engine, job);
          const task = store.task(job.taskId!)!;
          engine.enqueue({ kind: "dev.fix", agentId: task.assigneeId, cardId, taskId: task.id, data: { settled: result.changes } });
        });
        return;

      case "dev.work":
      case "dev.fix": {
        const needed = await needsReview(engine, store.task(job.taskId!)!);
        store.tx(() => {
          done();
          const reviewer = needed && engine.hired(companyId, "reviewer");
          if (!reviewer) return toQa(engine, job);
          store.updateTask(job.taskId!, { status: "review" });
          syncColumn(engine, cardId);
          engine.enqueue({ kind: "reviewer.review", agentId: reviewer.id, cardId, taskId: job.taskId });
        });
        return;
      }

      case "reviewer.review":
        store.tx(() => {
          done();
          if (result.type === "review" && !result.approved) sendBack(engine, job);
          else toQa(engine, job);
        });
        return;

      case "qa.test":
        if (result.type === "qa" && result.passed) await passTask(engine, job, done);
        else {
          // The developer goes on in the same folder, and would hand in whatever QA left there.
          await putBack(engine, companyId, engine.taskPath(engine.card(cardId), store.task(job.taskId!)!));
          store.tx(() => failTask(engine, job, done));
        }
        return;

      case "pm.wrap_up":
        await wrapUp(engine, job, done);
        return;

      case "answer":
        store.tx(() => {
          done();
          const { column } = engine.card(cardId);
          // Answering a question about a finished card needed a folder again.
          if (["deploying", "done", "cancelled"].includes(column)) store.set(`cleanup:${cardId}`, true);
        });
    }
  });
}

/** Back to the last commit, without what was left there by somebody whose files aren't kept. */
async function putBack(engine: Engine, companyId: string, path: string) {
  if (existsSync(path)) await engine.repo(companyId).discardChanges(path);
}

function toDesign(engine: Engine, { companyId, cardId }: Job) {
  engine.enqueue({ kind: "architect.design", agentId: engine.byRole(companyId, "architect").id, cardId });
}

/** Queues the developers for tasks that haven't been handed out yet. */
function startNewTasks(engine: Engine, cardId: string): boolean {
  const { store } = engine;
  const queued = new Set(store.cardJobs(cardId).map((job) => job.kind === "dev.work" && job.taskId));
  const fresh = store.tasks(cardId).filter((task) => task.status === "todo" && !queued.has(task.id));
  for (const task of fresh) {
    engine.enqueue({ kind: "dev.work", agentId: task.assigneeId, cardId, taskId: task.id });
  }
  // Whatever InfoSec said was about the work without these.
  if (fresh.length) store.updateCard(cardId, { column: "in_progress", security: null });
  return fresh.length > 0;
}

/** Whether there is anything in a task for a Code Reviewer, if somebody has that job. */
export async function needsReview(engine: Engine, task: Task): Promise<boolean> {
  // Sent back once more than that, the Architect has settled it, and only a rewrite of the task starts again.
  return (task.reviewRounds ?? 0) <= MAX_REVIEW_ROUNDS && (await engine.changesCode(engine.card(task.cardId), task));
}

function toQa(engine: Engine, { companyId, cardId, taskId }: Job) {
  engine.store.updateTask(taskId!, { status: "qa" });
  syncColumn(engine, cardId);
  engine.enqueue({ kind: "qa.test", agentId: engine.byRole(companyId, "qa").id, cardId, taskId });
}

function toReport(engine: Engine, { companyId, cardId }: Job) {
  engine.enqueue({ kind: "pm.wrap_up", agentId: engine.byRole(companyId, "pm").id, cardId });
}

/** The reviewer wants changes. When that has happened too often, the Architect decides. */
function sendBack(engine: Engine, { companyId, cardId, taskId }: Job) {
  const { store } = engine;
  const reviewRounds = (store.task(taskId!)!.reviewRounds ?? 0) + 1;
  const { assigneeId } = store.updateTask(taskId!, { status: "changes_requested", reviewRounds });
  if (reviewRounds > MAX_REVIEW_ROUNDS) {
    engine.enqueue({ kind: "architect.settle", agentId: engine.byRole(companyId, "architect").id, cardId, taskId });
  } else engine.enqueue({ kind: "dev.fix", agentId: assigneeId, cardId, taskId, data: { review: true } });
}

/** A card is in QA once no task is with a developer or the Code Reviewer. */
function syncColumn(engine: Engine, cardId: string) {
  const open = engine.store.tasks(cardId).some((task) => ["todo", "in_progress", "review", "changes_requested"].includes(task.status));
  const column = open ? "in_progress" : "qa";
  if (engine.card(cardId).column !== column) engine.store.updateCard(cardId, { column });
}

async function passTask(engine: Engine, job: Job, done: () => void) {
  const { store } = engine;
  const card = engine.card(job.cardId);
  const task = store.task(job.taskId!)!;
  const repo = engine.repo(job.companyId);
  const developer = store.agent(task.assigneeId)!;
  const result = await repo.merge(card.branch!, task.branch!, `Merge task ${task.number}: ${task.title}`);

  store.tx(() => {
    done();
    if (result.status === "conflict") {
      store.updateTask(task.id, { status: "changes_requested" });
      store.putMessage(
        newMessage({
          companyId: job.companyId,
          cardId: card.id,
          taskId: task.id,
          from: "system",
          to: developer.id,
          kind: "handoff",
          body: `Task ${task.number} passed QA but conflicts with work merged meanwhile, in ${result.files.join(", ")}.`,
        }),
      );
      engine.enqueue({ kind: "dev.fix", agentId: developer.id, cardId: card.id, taskId: task.id, data: { mergeFrom: "card" } });
      syncColumn(engine, card.id);
      return;
    }
    store.updateTask(task.id, { status: "merged" });
    const architect = engine.byRole(job.companyId, "architect");
    store.putMessage(
      newMessage({
        companyId: job.companyId,
        cardId: card.id,
        taskId: task.id,
        from: developer.id,
        to: architect.id,
        kind: "report",
        body: `Task ${task.number} is finished and merged.\n\n${task.summary ?? ""}`.trim(),
      }),
    );
    store.set(`cleanup:${card.id}`, true);
    syncColumn(engine, card.id);
    if (store.tasks(card.id).every((other) => other.status === "merged" || other.status === "cancelled")) {
      engine.enqueue({ kind: "architect.sign_off", agentId: architect.id, cardId: card.id });
    }
  });
}

function failTask(engine: Engine, job: Job, done: () => void) {
  const { store } = engine;
  const { settings } = engine.company(job.companyId);
  const before = store.task(job.taskId!)!;
  const failures = before.qaFailures + 1;
  const escalate = failures >= settings.maxQaFailures;
  const task = store.updateTask(before.id, {
    status: "changes_requested",
    qaFailures: failures,
    escalations: before.escalations + (escalate ? 1 : 0),
  });
  done();
  syncColumn(engine, job.cardId);
  if (!escalate) {
    engine.enqueue({ kind: "dev.fix", agentId: task.assigneeId, cardId: job.cardId, taskId: task.id });
    return;
  }
  const architect = engine.byRole(job.companyId, "architect");
  if (task.escalations < 2) {
    engine.enqueue({ kind: "architect.escalation", agentId: architect.id, cardId: job.cardId, taskId: task.id });
    return;
  }
  askOwnerAboutTask(engine, job, task, architect.id);
}

/** The Architect's rewrite didn't help either. Their next try waits for the owner's word. */
function askOwnerAboutTask(engine: Engine, job: Job, task: Task, architectId: string) {
  const { store } = engine;
  const question = newMessage({
    companyId: job.companyId,
    cardId: job.cardId,
    taskId: task.id,
    from: architectId,
    to: "user",
    kind: "question",
    body: `Task ${task.number} ("${task.title}") keeps failing QA, even after I rewrote it. How should we go on? You can give more direction, or tell me what may be left out. Cancelling the card stops the work.\n\nQA's latest report:\n\n${task.qaReport ?? ""}`,
    bubble: "I could use the boss on this one.",
  });
  store.putMessage(question);
  engine.enqueue({
    kind: "architect.escalation",
    agentId: architectId,
    cardId: job.cardId,
    taskId: task.id,
    state: "waiting",
    waitingOn: question.id,
    data: { stuck: true },
  });
  engine.refreshNeedsYou(job.cardId);
}

async function wrapUp(engine: Engine, job: Job, done: () => void) {
  const { store } = engine;
  const { settings } = engine.company(job.companyId);
  let note: string | null = null;
  if (settings.autoMerge && !settings.deployCommand) {
    if ((store.get<number>(`conflicts:${job.cardId}`) ?? 0) >= MAX_AUTO_CONFLICTS) {
      note = "The default branch keeps changing in ways that conflict with this card, so it wasn't merged by itself. Approve it to try once more.";
    } else {
      try {
        await engine.mergeCard(job.cardId, done);
        return;
      } catch (error) {
        if (!(error instanceof Refusal)) throw error;
        note = `The work is finished, but couldn't be merged by itself. ${messageOf(error)}`;
      }
    }
  }
  store.tx(() => {
    done();
    store.set(`note:${job.cardId}`, note);
    store.updateCard(job.cardId, { column: "approval" });
    engine.refreshNeedsYou(job.cardId);
  });
}
