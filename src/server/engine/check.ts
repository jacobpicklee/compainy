// The company's check: a command, such as "scripts/check.sh", that has to pass on everything a
// card has, before the Architect looks at it. QA is asked to run the tests; this makes sure of it.
// It runs in the sandbox, because it's code the team wrote and the owner hasn't approved. What has
// to be checked is in the store, so a check that was cut short runs again after a restart.
import { mkdirSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Card } from "../../shared/types.ts";
import { messageOf } from "../errors.ts";
import type { CommandResult } from "../runner/types.ts";
import { lastLineOf } from "./deploy.ts";
import type { Engine, Run } from "./index.ts";
import { MAX_CHECK_ROUNDS } from "./limits.ts";
import { cap } from "./prompts.ts";

interface Check {
  /** Why the owner has to look at it. Until they try again, it waits. */
  problem: string | null;
}
const checkKey = (cardId: string) => `check:${cardId}`;
const roundsKey = (cardId: string) => `check-rounds:${cardId}`;
const passedKey = (cardId: string) => `checked:${cardId}`;

export const checkProblem = (engine: Engine, cardId: string) => engine.store.get<Check>(checkKey(cardId))?.problem ?? null;
/** The command that passed on the work as it is now, or null. */
export const passedCheck = (engine: Engine, cardId: string) => engine.store.get<string>(passedKey(cardId));

/** Every task is merged, so the whole can be checked. Call inside a transaction, like the next two. */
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
export const checkDue = (engine: Engine, cardId: string) =>
  engine.store.get<Check>(checkKey(cardId))?.problem === null && !engine.running.has(checkKey(cardId));

/** Starts the checks that are due. They cost nothing of the plan, so only a paused company or a missing folder holds them back. */
export function startChecks(engine: Engine, isHeld: (companyId: string) => boolean, hasRoom: () => boolean) {
  for (const cardId of engine.store.keys("check:")) {
    const card = engine.card(cardId);
    const { paused, settings } = engine.company(card.companyId);
    if (engine.running.has(checkKey(cardId))) continue;
    if (!settings.checkCommand) engine.store.tx(() => goOn(engine, card));
    else if (!paused && !isHeld(card.companyId) && checkDue(engine, cardId) && hasRoom()) start(engine, card, settings.checkCommand);
  }
}

function goOn(engine: Engine, card: Card) {
  dropCheck(engine, card.id);
  engine.store.set(roundsKey(card.id), null);
  engine.enqueue({ kind: "architect.sign_off", agentId: engine.byRole(card.companyId, "architect").id, cardId: card.id });
  engine.refreshNeedsYou(card.id);
}

function start(engine: Engine, card: Card, command: string) {
  const { store } = engine;
  const key = checkKey(card.id);
  const run: Run = {
    jobId: key, agentId: key, cardId: card.id,
    turnId: crypto.randomUUID(), // Only so that it takes a place among the turns, because it builds too.
    cwd: engine.cardPath(card), abort: new AbortController(), lastSign: Date.now(), done: Promise.resolve(),
  };
  const repo = engine.repo(card.companyId);
  const work = async () => {
    const result = await repo
      .lock(() => engine.cleanCardFolder(run, card))
      .then(() => engine.runCommand(run, card.companyId, command))
      .catch((error): CommandResult => ({ outcome: "error", output: messageOf(error) }));
    if (engine.isStopped) return;
    await repo.lock(async () => {
      // The PM's docs are committed from this folder later.
      await engine.cleanCardFolder(run, card);
      if (engine.isStopped) return;
      store.tx(() => {
        store.updateCard(card.id, { checking: false });
        // Cancelled, or the owner changed the command meanwhile, and then the new one runs.
        if (!store.get(key) || engine.company(card.companyId).settings.checkCommand !== command) return;
        settle(engine, engine.card(card.id), command, result);
      });
    });
  };
  engine.running.set(key, run);
  store.updateCard(card.id, { checking: true });
  run.done = work()
    .catch((error) => {
      if (engine.isStopped) return;
      store.tx(() => {
        store.updateCard(card.id, { checking: false });
        if (store.get(key)) hold(engine, card, `The check couldn't be run. ${messageOf(error)}`);
      });
    })
    .finally(() => {
      engine.running.delete(key);
      if (!engine.isStopped) engine.poke();
    });
}

function hold(engine: Engine, card: Card, problem: string) {
  engine.store.set(checkKey(card.id), { problem } satisfies Check);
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

function settle(engine: Engine, card: Card, command: string, result: CommandResult) {
  const { store } = engine;
  const { outcome } = result;
  const output = Bun.stripANSI(result.output);
  if (outcome === "passed") {
    store.set(passedKey(card.id), command);
    engine.log(card, `The check passed on card ${card.number}.`);
    return goOn(engine, card);
  }
  if (outcome !== "failed") return hold(engine, card, `The check couldn't be run. ${cap(output, 1000) || "It didn't end in time."}`);

  // Longer than any row of backticks in the output, which could otherwise end the block early.
  const fence = "`".repeat(Math.max(3, ...[...output.matchAll(/`+/g)].map(([ticks]) => ticks.length + 1)));
  const shown = `The end of what \`${command}\` printed:\n\n${fence}\n${output || "(nothing)"}\n${fence}`;
  const rounds = (store.get<number>(roundsKey(card.id)) ?? 0) + 1;
  if (rounds > MAX_CHECK_ROUNDS) return hold(engine, card, stillFails(engine, card, output));
  dropCheck(engine, card.id);
  store.set(roundsKey(card.id), rounds);
  const task = engine.addServerTask(card.id, {
    title: "Make the check pass",
    description: `The server ran the company's check on everything this card has so far, and it failed. Fix the cause where it is, also if it was there before this card. If the code is right and a test is out of date, say so in your summary.\n\n${shown}`,
    acceptance: [`\`${command}\` passes`, "The check and its tests are as strict as before", "Everything else the card asks for still works"],
  });
  // Whatever InfoSec said was about the work without this.
  store.updateCard(card.id, { column: "in_progress", security: null });
  engine.enqueue({ kind: "dev.work", agentId: task.assigneeId, cardId: card.id, taskId: task.id });
  engine.log(card, `The check failed on card ${card.number}, so there is a task to fix it.`, "warn");
}
