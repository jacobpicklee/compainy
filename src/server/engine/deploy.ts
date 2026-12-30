// Deploying: once the owner has approved a card and it's merged, the server runs the
// company's deploy command in the owner's checkout. That is code the team wrote, running
// outside the sandbox, so nothing but the owner's approval may lead here. One deploy puts
// everything live that was merged by then. What has to be deployed is in the store, so a
// deploy that was cut short runs again after a restart. When it's the merged code that is broken,
// the last card merged goes back to its developer, and the others wait for that.
import { closeSync, mkdirSync, openSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Company } from "../../shared/types.ts";
import { messageOf } from "../errors.ts";
import type { Engine } from "./index.ts";
import { CODE_IS_BROKEN, DEPLOY_KILL_MS, DEPLOY_MS } from "./limits.ts";
import { cap, printed } from "./prompts.ts";
import { sendBackForDeploy } from "./workflow.ts";

/** Why the last deploy of a card didn't work. Until the owner tries again, it waits. */
const problemKey = (cardId: string) => `deploy-problem:${cardId}`;
export const deployProblem = (engine: Engine, cardId: string) => engine.store.get<string>(problemKey(cardId));

const merged = (engine: Engine, companyId: string) => engine.store.cards(companyId).filter(({ column }) => column === "deploying");
/** While a card is being fixed, a deploy would only fail again. */
export const deployDue = (engine: Engine, companyId: string) =>
  !engine.store.cards(companyId).some(({ fixingDeploy }) => fixingDeploy) && merged(engine, companyId).some(({ id }) => !deployProblem(engine, id));

/** When a card was merged. */
const landedKey = (cardId: string) => `landed:${cardId}`;
export const isLanded = (engine: Engine, cardId: string) => engine.store.set(landedKey(cardId), Date.now());
const landedAt = (engine: Engine, cardId: string) => engine.store.get<number>(landedKey(cardId)) ?? 0;

/** Lets a deploy that didn't work run again. Call inside a transaction. */
export const retryDeploy = (engine: Engine, cardId: string) => engine.store.set(problemKey(cardId), null);

/** Cards stop waiting to go live, because they are or because the owner took the deploy command away. */
export function settleDeploy(engine: Engine, companyId: string, deployed: boolean) {
  const { store } = engine;
  store.tx(() => {
    for (const card of merged(engine, companyId)) {
      store.set(problemKey(card.id), null);
      store.updateCard(card.id, { column: "done", deployed });
      engine.refreshNeedsYou(card.id);
      if (deployed) engine.log(card, `Card ${card.number} is live.`);
    }
  });
}

/** The owner doesn't want the fix. Nothing is deployed by itself then, because it would only fail again. Call inside a transaction. */
export function stopDeployFix(engine: Engine, cardId: string) {
  const { store } = engine;
  const { companyId } = store.updateCard(cardId, { column: "deploying", merging: false, fixingDeploy: false });
  if (store.task(cardId)) store.updateTask(cardId, { status: "merged" });
  for (const { id } of merged(engine, companyId)) {
    if (!deployProblem(engine, id)) store.set(problemKey(id), "The code didn't build or pass its tests, and you stopped the fix. Trying again deploys the code as it is now.");
    engine.refreshNeedsYou(id);
  }
}

export async function deploy(engine: Engine, company: Company, home: string, signal: AbortSignal): Promise<void> {
  const { store } = engine;
  const cards = merged(engine, company.id).filter(({ id }) => !deployProblem(engine, id));
  const result = await run(engine, company, home, signal).catch((error) => ({ problem: messageOf(error), broken: null }));
  if (engine.isStopped) return;
  if (!result) return settleDeploy(engine, company.id, true);
  const { problem, broken } = result;
  // Its folder and branch may just be being removed, which holds the lock.
  if (broken !== null) return engine.repo(company.id).lock(async () => {
    if (engine.isStopped) return;
    const last = cards.reduce((a, b) => (landedAt(engine, b.id) > landedAt(engine, a.id) ? b : a));
    store.tx(() => {
      sendBackForDeploy(engine, last.id, broken);
      engine.refreshNeedsYou(last.id);
      engine.log(last, `${company.defaultBranch} doesn't build or pass its tests, so nothing went live. Card ${last.number} goes back to the developer.`, "warn");
    });
  });
  store.tx(() => {
    for (const card of cards) {
      store.set(problemKey(card.id), problem);
      engine.refreshNeedsYou(card.id);
      engine.log(card, `Card ${card.number} couldn't be deployed. ${problem}`, "error");
    }
  });
}

/** What went wrong. `broken`: what was printed, if the merged code is the cause. */
interface Failure {
  problem: string;
  broken: string | null;
}

async function run(engine: Engine, company: Company, home: string, signal: AbortSignal): Promise<Failure | null> {
  const repo = engine.repo(company.id);
  // Inside the lock, so that the Janitor is done first. They start nothing new while a deploy is under way.
  const blocked = await repo.lock(() => repo.notReadyToDeploy(company.defaultBranch));
  if (blocked) return { problem: blocked, broken: null };
  if (signal.aborted) return { problem: "The server is stopping.", broken: null };

  const folder = join(home, "deploys");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const log = join(folder, `${company.id}.log`);
  const output = openSync(log, "w", 0o600);
  const command = company.settings.deployCommand!;
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => name !== "PORT" && !name.startsWith("COMPAINY_")));
  let child: Bun.Subprocess;
  try {
    // In a process group of its own, so that it can be stopped with everything it started, and
    // a restart of this server doesn't cut it off halfway.
    child = Bun.spawn(["/bin/sh", "-c", command], { cwd: company.repoPath, env, stdin: "ignore", stdout: output, stderr: output, detached: true });
  } finally {
    closeSync(output);
  }
  const send = (name: "SIGTERM" | "SIGKILL") => {
    try {
      process.kill(-child.pid, name);
    } catch {} // It has ended by itself.
  };
  let late = false;
  const tooLong = setTimeout(() => ((late = true), send("SIGTERM")), DEPLOY_MS);
  const muchTooLong = setTimeout(() => send("SIGKILL"), DEPLOY_MS + DEPLOY_KILL_MS);
  // Asked, not killed: a command that is swapping versions may ignore it and finish first.
  const stop = () => send("SIGTERM");
  signal.addEventListener("abort", stop, { once: true });
  const code = await child.exited;
  signal.removeEventListener("abort", stop);
  clearTimeout(tooLong);
  clearTimeout(muchTooLong);
  if (code === 0) return null;
  const file = Bun.file(log);
  const end = Bun.stripANSI(await file.slice(Math.max(0, file.size - 20_000)).text()).trim();
  const why = late ? "It took more than an hour." : lastLineOf(end) || `The command ended with exit code ${code}.`;
  return {
    problem: `${why}\n\nAll its output is in ${log.replace(homedir(), "~")}`,
    broken: !late && code === CODE_IS_BROKEN ? printed(command, end) : null,
  };
}
export const lastLineOf = (text: string) => cap(text.split(/[\r\n]+/).findLast((line) => line.trim())?.trim() ?? "", 1000);

/** The merged card's own words when deploying it failed. */
export const deployFailed = (problem: string) => `It's merged, but deploying it didn't work. ${problem}`;
