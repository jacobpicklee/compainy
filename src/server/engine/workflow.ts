// What happens after an agent finished a job. Git steps come first and can be
// repeated; then one transaction closes the job and moves the work on. If the
// process dies in between, the whole step runs again after the restart.
import { existsSync } from "node:fs";
import type { Agent, Company } from "../../shared/types.ts";
import { openFindings } from "../../shared/verdicts.ts";
import { type Checker, CHECKS, isCheck, type Job } from "../store.ts";
import { messageOf, Refusal } from "../errors.ts";
import { askCheck } from "./check.ts";
import type { Engine } from "./index.ts";
import { MAX_AUTO_CONFLICTS, MAX_REVIEW_ROUNDS } from "./limits.ts";
import { currentVerdicts, reportOf } from "./report.ts";

/** How far the checking of a card is. */
export interface Round {
  /** The last one that started, counted over the card's whole life. */
  number: number;
  /** The first one since the owner last asked for something. */
  since: number;
  /** How many there were in a row without the owner. */
  tries: number;
  /** Who looks next. Null: everybody who checks. */
  next: Agent["role"][] | null;
  /** The card's commit that was checked last. The next round only looks at what was done since. Null: at the whole card. */
  checked: string | null;
  /** A finished card conflicted with the default branch, so it's about how the two were merged. */
  onlyMerge: boolean;
  /** For a card that is `merging`: the owner has approved it. Otherwise it's only merged while `mergesAlone`. */
  approved: boolean;
}
const roundKey = (cardId: string) => `round:${cardId}`;
export const roundOf = (engine: Engine, cardId: string) =>
  engine.store.get<Round>(roundKey(cardId)) ?? { number: 0, since: 1, tries: 0, next: null, checked: null, onlyMerge: false, approved: false };
const updateRound = (engine: Engine, cardId: string, patch: Partial<Round>) =>
  engine.store.set(roundKey(cardId), { ...roundOf(engine, cardId), ...patch } satisfies Round);

export async function finishJob(engine: Engine, { id }: Job): Promise<void> {
  const { store } = engine;
  const companyId = store.job(id)!.companyId;
  await engine.repo(companyId).lock(async () => {
    const job = store.job(id);
    if (engine.isStopped || job?.state !== "running" || !job.result) return;
    const { cardId, result, kind } = job;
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
    if (isCheck(kind)) return finishCheck(engine, job, done);

    switch (kind) {
      case "pm.review":
        store.tx(() => {
          done();
          const uiux = result.type === "submitted" && result.mockup && engine.hired(companyId, "uiux");
          if (!uiux) return startWork(engine, cardId);
          store.updateCard(cardId, { column: "design" });
          engine.enqueue({ kind: "uiux.mockup", agentId: uiux.id, cardId });
        });
        return;

      case "uiux.mockup": {
        // The developer goes on in this folder, and would hand in whatever was left there.
        const path = engine.cardPath(engine.card(cardId));
        if (existsSync(path)) await engine.repo(companyId).discardChanges(path);
        store.tx(() => {
          done();
          startWork(engine, cardId);
        });
        return;
      }

      case "dev.work":
      case "dev.fix":
        store.tx(() => {
          done();
          store.updateTask(cardId, { status: "qa" });
          store.updateCard(cardId, { column: "qa", merging: false });
          askCheck(engine, cardId);
        });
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

function startWork(engine: Engine, cardId: string) {
  // Whoever it was for may have gone since.
  const developer = engine.developerOf(engine.card(cardId));
  engine.assign(cardId, developer, "todo");
  engine.store.updateCard(cardId, { column: "in_progress" });
  engine.enqueue({ kind: "dev.work", agentId: developer.id, cardId, taskId: cardId });
}

/** Gives a card back to its developer. `data` says why. Call inside a transaction, like the next four. */
export function sendBack(engine: Engine, cardId: string, data: Job["data"]) {
  const developer = engine.developerOf(engine.card(cardId));
  engine.assign(cardId, developer, "changes_requested");
  engine.store.updateCard(cardId, { column: "in_progress", merging: false });
  engine.enqueue({ kind: "dev.fix", agentId: developer.id, cardId, taskId: cardId, data });
}

/** The owner wants something else, so everybody looks at the whole card again. */
export function sendBackForOwner(engine: Engine, cardId: string, messageId: string) {
  updateRound(engine, cardId, { since: roundOf(engine, cardId).number + 1, tries: 0, next: null, checked: null, onlyMerge: false });
  sendBack(engine, cardId, { messageId });
}

/** It was merged, but the code turned out to be broken when it was to go live. Only the fix is new, and everybody looks at that. */
export function sendBackForDeploy(engine: Engine, cardId: string, output: string) {
  updateRound(engine, cardId, { since: roundOf(engine, cardId).number + 1, tries: 0, next: null, checked: null, onlyMerge: false, approved: false });
  engine.store.set(`conflicts:${cardId}`, null);
  engine.store.updateCard(cardId, { fixingDeploy: true });
  sendBack(engine, cardId, { deploy: output });
}

/** A finished card doesn't go together with what is new on the default branch. `head` is the card as it was checked, so only the merge is new. */
export function sendBackForMerge(engine: Engine, cardId: string, head: string, data: Job["data"] = { mergeFrom: "default" }) {
  const reader = engine.hired(engine.card(cardId).companyId, "reviewer") ? "reviewer" : "qa";
  updateRound(engine, cardId, { tries: 0, next: [reader], checked: head, onlyMerge: true });
  const key = `conflicts:${cardId}`;
  engine.store.set(key, (engine.store.get<number>(key) ?? 0) + 1);
  sendBack(engine, cardId, data);
}

/** The default branch has moved since a finished card was checked, so the check has to pass once more before it's merged. */
export function checkBeforeMerge(engine: Engine, cardId: string, head: string, approved: boolean) {
  const { store } = engine;
  updateRound(engine, cardId, { checked: head, approved });
  store.set(`note:${cardId}`, null);
  const card = store.updateCard(cardId, { column: "qa", merging: true });
  askCheck(engine, cardId);
  engine.refreshNeedsYou(cardId);
  engine.log(card, `${engine.company(card.companyId).defaultBranch} has changed since card ${card.number} was checked, so the check runs once more before it's merged.`);
}

// ---- Checking ----------------------------------------------------------------

/**
 * Has everybody whose turn it is look at the card, side by side. Without anybody, the owner is
 * next. Runs inside the repository lock.
 */
export async function startRound(engine: Engine, cardId: string, alsoInTx: () => void) {
  const { store } = engine;
  const card = engine.card(cardId);
  const hasCode = await engine.changesCode(card);
  const { head } = await engine.changesOf(card);
  const isStarted = store.tx(() => {
    const { number, tries, next, checked } = roundOf(engine, cardId);
    const checkers = (Object.keys(CHECKS) as Checker[]).filter((role) => (hasCode ? (next?.includes(role) ?? true) : role === "reviewer") && engine.hired(card.companyId, role));
    if (!checkers.length) return false;
    alsoInTx();
    const round = number + 1;
    updateRound(engine, cardId, { number: round, tries: tries + 1, checked: head });
    for (const role of checkers) {
      engine.enqueue({ kind: CHECKS[role], agentId: engine.byRole(card.companyId, role).id, cardId, taskId: cardId, data: { round, since: checked } });
    }
    return true;
  });
  if (!isStarted) await toApproval(engine, cardId, alsoInTx);
}

/** One checker is done. The last one of the round decides where the card goes. */
async function finishCheck(engine: Engine, job: Job, done: () => void) {
  const { store } = engine;
  const { cardId, data: { round } } = job;
  await engine.removeCheckFolder(engine.card(cardId), store.agent(job.agentId)!);
  const isOpen = store.cardJobs(cardId).some(({ id, kind, state, data }) => id !== job.id && isCheck(kind) && data.round === round && state !== "done" && state !== "cancelled");
  if (isOpen) return store.tx(done);

  const found = (store.task(cardId)!.verdicts ?? []).filter((verdict) => verdict.round === round && verdict.findings.length);
  if (!found.length || roundOf(engine, cardId).tries >= MAX_REVIEW_ROUNDS) return toApproval(engine, cardId, done);
  store.tx(() => {
    done();
    updateRound(engine, cardId, { next: found.map(({ role }) => role) });
    sendBack(engine, cardId, { round });
  });
}

/** Whether finished cards are merged without asking the owner. Deploying always needs their approval. */
export const mergesAlone = ({ settings }: Company) => settings.autoMerge && !settings.deployCommand;

/** Puts the report together and brings the card to the owner, or merges it if they want that. */
async function toApproval(engine: Engine, cardId: string, alsoInTx: () => void) {
  const { store } = engine;
  const company = engine.company(engine.card(cardId).companyId);
  const report = reportOf(engine, cardId);
  const open = openFindings(currentVerdicts(engine, cardId)).length;
  const finish = () => {
    alsoInTx();
    store.updateTask(cardId, { status: "merged" });
    store.updateCard(cardId, { report });
  };
  let note = open ? `${open === 1 ? "One thing that was found is" : `${open} things that were found are`} still open. The report says what. Approve the card as it is, or ask for changes.` : null;
  if (!note && mergesAlone(company)) {
    if ((store.get<number>(`conflicts:${cardId}`) ?? 0) >= MAX_AUTO_CONFLICTS) {
      note = "The default branch keeps changing in ways that conflict with this card, so it wasn't merged by itself. Approve it to try once more.";
    } else {
      try {
        return await engine.land(cardId, false, finish);
      } catch (error) {
        note = notMerged(error);
      }
    }
  }
  store.tx(() => {
    finish();
    askOwner(engine, cardId, note);
  });
}

/** What the owner reads when their checkout is in the way of a merge. Anything else that went wrong is thrown again. */
export function notMerged(error: unknown): string {
  if (!(error instanceof Refusal)) throw error;
  return `The work is finished, but couldn't be merged by itself. ${messageOf(error)}`;
}

/** Has the card wait for the owner's approval. `note`: what is special about it. Call inside a transaction. */
export function askOwner(engine: Engine, cardId: string, note: string | null) {
  engine.store.set(`note:${cardId}`, note);
  engine.store.updateCard(cardId, { column: "approval", merging: false });
  engine.refreshNeedsYou(cardId);
}
