// What the server does with a card whenever its developer has handed it in: it brings in the
// default branch if that has moved, runs the company's check, a command such as "scripts/check.sh",
// and then has everybody who checks look. If the default branch moves again before a finished card is
// merged, the card goes through this once more, and then it's merged. The command runs in the sandbox,
// because it's code the team wrote and the owner hasn't approved. That a card is due is in the store,
// so whatever was cut short runs again after a restart.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Card } from "../../shared/types.ts";
import type { Job } from "../store.ts";
import { messageOf } from "../errors.ts";
import type { CommandResult } from "../runner/types.ts";
import { lastLineOf } from "./deploy.ts";
import type { Engine, Run } from "./index.ts";
import { MAX_CHECK_ROUNDS } from "./limits.ts";
import { cap } from "./prompts.ts";
import { askOwner, mergesAlone, notMerged, roundOf, sendBack, sendBackForMerge, startRound } from "./workflow.ts";

interface Check {
  /** Why the owner has to look at it. Until they try again, or change the command, it waits. */
  problem: string | null;
  /** The command that was to run when there was a problem. */
  command?: string;
}
const checkKey = (cardId: string) => `check:${cardId}`;
const roundsKey = (cardId: string) => `check-rounds:${cardId}`;
const passedKey = (cardId: string) => `checked:${cardId}`;
const commandOf = (engine: Engine, { companyId }: Card) => engine.company(companyId).settings.checkCommand ?? "";

export const checkProblem = (engine: Engine, cardId: string) => engine.store.get<Check>(checkKey(cardId))?.problem ?? null;
/** It has been handed in, and nobody has been asked to look at it yet. */
export const isCheckOpen = (engine: Engine, cardId: string) => engine.store.get(checkKey(cardId)) !== null;
/** The command that passed on the work as it is now, or null. */
export const passedCheck = (engine: Engine, cardId: string) => engine.store.get<string>(passedKey(cardId));

/** The card was handed in. Call inside a transaction, like the next two. */
export function askCheck(engine: Engine, cardId: string) {
  engine.store.set(passedKey(cardId), null);
  engine.store.set(checkKey(cardId), { problem: null } satisfies Check);
}

/** Gives the team another go, however often the check failed. */
export function retryCheck(engine: Engine, cardId: string) {
  engine.store.set(roundsKey(cardId), null);
  askCheck(engine, cardId);
}

export const dropCheck = (engine: Engine, cardId: string) => engine.store.set(checkKey(cardId), null);

/** It waits to be run, and not for the owner. */
export function checkDue(engine: Engine, cardId: string) {
  const check = engine.store.get<Check>(checkKey(cardId));
  if (!check || engine.running.has(checkKey(cardId))) return false;
  return check.problem === null || check.command !== commandOf(engine, engine.card(cardId));
}

/**
 * A deploy builds from the files that a merge changes. And of several cards that are about to be
 * merged only one is checked at a time, because its merge makes the others' checks out of date.
 */
const mustWait = (engine: Engine, { companyId, merging }: Card) =>
  merging && (engine.isDeploying(companyId) || [...engine.running.values()].some(({ jobId, cardId }) => jobId === checkKey(cardId) && engine.card(cardId).merging && engine.card(cardId).companyId === companyId));

/**
 * Starts what is due. It costs nothing of the plan, so only a paused company or a missing folder holds
 * a command back. A pause doesn't hold back what is about to be merged, like a deploy.
 */
export function startChecks(engine: Engine, isHeld: (companyId: string) => boolean, hasRoom: () => boolean) {
  for (const cardId of engine.store.keys("check:")) {
    if (!checkDue(engine, cardId)) continue;
    const card = engine.card(cardId);
    if (mustWait(engine, card)) continue;
    const command = commandOf(engine, card);
    if (!command || ((card.merging || !engine.company(card.companyId).paused) && !isHeld(card.companyId) && hasRoom())) start(engine, card, command);
  }
}

function start(engine: Engine, card: Card, command: string) {
  const { store } = engine;
  const key = checkKey(card.id);
  const run: Run = {
    jobId: key, agentId: key, cardId: card.id,
    // Only so that it takes a place among the turns: a command builds too, and without one, a new card would
    // take the developer's place right before those who check this one need it.
    turnId: crypto.randomUUID(),
    cwd: engine.cardPath(card), abort: new AbortController(), lastSign: Date.now(), done: Promise.resolve(),
  };
  const repo = engine.repo(card.companyId);
  /** Nobody has cancelled the card. */
  const isWanted = () => !engine.isStopped && store.get(key) !== null;
  const isOver = () => {
    if (engine.card(card.id).checking) store.updateCard(card.id, { checking: false });
  };

  const work = async () => {
    const isReady = await repo.lock(async () => {
      if (!isWanted()) return false;
      // The server stopped between the merge and writing it down. Another merge would hide what the card changed.
      if (card.merging && (await repo.isAncestor(await repo.tip(card.branch!), await repo.tip(engine.company(card.companyId).defaultBranch)))) {
        store.tx(isOver);
        await merge(engine, card, () => dropCheck(engine, card.id));
        return false;
      }
      if (!(await bringInDefault(engine, card))) return false;
      if (command) await engine.cleanCardFolder(run, card);
      return true;
    });
    if (!isReady || !isWanted()) return;
    const result: CommandResult = command ? await engine.runCommand(run, card.companyId, command) : { outcome: "passed", output: "" };
    if (engine.isStopped) return;
    await repo.lock(async () => {
      // The developer goes on in this folder.
      if (command) await engine.cleanCardFolder(run, card);
      if (engine.isStopped) return;
      store.tx(isOver);
      // Cancelled, or the owner changed the command meanwhile, and then the new one runs.
      if (isWanted() && commandOf(engine, card) === command) await settle(engine, engine.card(card.id), command, result);
    });
  };
  engine.running.set(key, run);
  store.tx(() => {
    if (checkProblem(engine, card.id)) store.set(key, { problem: null } satisfies Check);
    if (command) store.updateCard(card.id, { checking: true });
    engine.refreshNeedsYou(card.id);
  });
  run.done = work()
    .catch((error) => {
      if (engine.isStopped) return;
      store.tx(() => {
        if (store.get(key)) hold(engine, card, command, `The card couldn't be prepared for checking. ${messageOf(error)}`);
      });
    })
    .finally(() => {
      engine.running.delete(key);
      if (engine.isStopped) return;
      store.tx(isOver);
      engine.poke();
    });
}

/** Gives the card back to its developer. If it was finished before, only what they do now is new. */
const giveBack = (engine: Engine, { id, merging }: Card, data: Job["data"]) =>
  merging ? sendBackForMerge(engine, id, roundOf(engine, id).checked!, data) : sendBack(engine, id, data);

/** Merges what is new on the default branch into the card. A conflict goes to the developer, and then this is false. */
async function bringInDefault(engine: Engine, card: Card): Promise<boolean> {
  const { defaultBranch } = engine.company(card.companyId);
  const result = await engine.repo(card.companyId).merge(card.branch!, defaultBranch, `Bring in the latest ${defaultBranch}`);
  if (result.status !== "conflict") return true;
  engine.store.tx(() => {
    dropCheck(engine, card.id);
    giveBack(engine, card, { mergeFrom: "default" });
    engine.log(card, `${defaultBranch} has changed in a way that conflicts with card ${card.number}, in ${result.files.join(", ")}.`);
  });
  return false;
}

function hold(engine: Engine, card: Card, command: string, problem: string) {
  engine.store.set(checkKey(card.id), { problem, command } satisfies Check);
  engine.refreshNeedsYou(card.id);
  engine.log(card, `Card ${card.number} is held up. ${problem}`, "error");
}

/** The card, the tray and Discord show this, so it has one line of the output. The owner finds the rest in a file. */
function stillFails(engine: Engine, card: Card, output: string) {
  const folder = join(engine.home, "checks");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const log = join(folder, `${card.companyId}.log`);
  writeFileSync(log, `${output}\n`, { mode: 0o600 });
  return `The check still fails after ${MAX_CHECK_ROUNDS} tries to fix it. Trying again gives the team another go. The output ends with "${lastLineOf(output)}", and more of it is in ${log.replace(homedir(), "~")}`;
}

/** Merges a finished card that the check has just passed on. `alsoInTx` records that. */
async function merge(engine: Engine, card: Card, alsoInTx: () => void) {
  // Meanwhile the owner may have started a deploy again, committed something, or decided that they want to be asked.
  if (engine.isDeploying(card.companyId)) return askCheck(engine, card.id);
  let note: string | null = null;
  if (roundOf(engine, card.id).approved || mergesAlone(engine.company(card.companyId))) {
    try {
      if (!(await engine.mergeCard(card.id, alsoInTx, true))) askCheck(engine, card.id);
      return;
    } catch (error) {
      note = notMerged(error);
    }
  }
  engine.store.tx(() => {
    alsoInTx();
    askOwner(engine, card.id, note);
  });
}

async function settle(engine: Engine, card: Card, command: string, result: CommandResult) {
  const { store } = engine;
  const { outcome } = result;
  const output = Bun.stripANSI(result.output);
  if (outcome === "passed") {
    const passed = () => {
      dropCheck(engine, card.id);
      store.set(roundsKey(card.id), null);
      if (!command) return;
      store.set(passedKey(card.id), command);
      engine.log(card, `The check passed on card ${card.number}.`);
    };
    return card.merging ? merge(engine, card, passed) : startRound(engine, card.id, passed);
  }
  store.tx(() => {
    if (outcome !== "failed") return hold(engine, card, command, `The check couldn't be run. ${cap(output, 1000) || "It didn't end in time."}`);
    const rounds = (store.get<number>(roundsKey(card.id)) ?? 0) + 1;
    if (rounds > MAX_CHECK_ROUNDS) return hold(engine, card, command, stillFails(engine, card, output));
    dropCheck(engine, card.id);
    store.set(roundsKey(card.id), rounds);
    // Longer than any row of backticks in the output, which could otherwise end the block early.
    const fence = "`".repeat(Math.max(3, ...[...output.matchAll(/`+/g)].map(([ticks]) => ticks.length + 1)));
    giveBack(engine, card, { check: `The end of what \`${command}\` printed:\n\n${fence}\n${output || "(nothing)"}\n${fence}` });
    engine.log(card, `The check failed on card ${card.number}, so it goes back to the developer.`, "warn");
  });
}
