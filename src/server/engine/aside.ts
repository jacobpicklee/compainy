// Turns that aren't a job on a card: somebody talking with the owner, the designer, and what
// happens once a day or a week. Each has a worktree of its own, which goes when the turn is over.
import { join } from "node:path";
import type { Company } from "../../shared/types.ts";
import { messageOf } from "../errors.ts";
import type { Access, RunResult } from "../runner/types.ts";
import { type Engine, failedTurn, type Run, type TurnRequest } from "./index.ts";
import { cap } from "./prompts.ts";

/** Their folders. After a restart nobody is in them any more. */
export const ASIDE_FOLDERS = ["chat", "chat-muse", "decorating", "ideas", "coaching"] as const;

export interface Aside {
  /** Names it among what is running. */
  key: string;
  /** An agent, or DESIGNER. */
  agentId: string;
  job: string;
  folder: (typeof ASIDE_FOLDERS)[number];
  limits: { access: Access; maxTurns: number; maxUsd: number };
  /** What it is about, if it's a card. */
  cardId?: string | null;
  /** To look at instead of the default branch, if it's still there. */
  branch?: string | null;
  /** Goes on next to whatever else they do, and takes no place among the turns that may run at once. */
  beside?: boolean;
}

/** Runs one. `end` is called in a transaction, unless the server is stopping. */
export function startAside(
  engine: Engine,
  company: Company,
  { key, agentId, job, folder, limits, cardId = null, branch, beside = false }: Aside,
  request: (run: Run) => Promise<Omit<TurnRequest, "cwd" | "onActivity">>,
  end: (result: RunResult) => void,
) {
  const { store } = engine;
  const repo = engine.repo(company.id);
  const cwd = join(repo.worktreeRoot, folder);
  const turnId = crypto.randomUUID();
  const run: Run = {
    jobId: key,
    agentId: beside ? key : agentId,
    // Cancelling a card stops the runs that work on it, and this one may be what cancels it.
    cardId: "",
    turnId, beside, cwd,
    abort: new AbortController(),
    lastSign: Date.now(),
    done: Promise.resolve(),
  };
  const isShown = () => !beside || !engine.isBusy(agentId);

  const turn = async () => {
    await repo.lock(async () => {
      const base = branch && (await repo.branchExists(branch)) ? branch : company.defaultBranch;
      await repo.ensureWorktree(cwd, null, base, true);
    });
    const wanted = await request(run);
    if (engine.isStopped || run.abort.signal.aborted) throw new Error("The turn was stopped before it began.");
    return engine.runAgent(run, company, limits, {
      ...wanted,
      cwd,
      onActivity: (state, detail) => {
        if (engine.isStopped || engine.running.get(key) !== run || !isShown()) return;
        store.setActivity(agentId, { state, detail: detail && cap(detail, 200), cardId, taskId: null });
      },
    });
  };
  const work = async () => {
    const result = await turn().catch(failedTurn);
    if (engine.isStopped) return;
    store.tx(() => {
      engine.recordTurn(run, result);
      end(result);
    });
    await repo.lock(() => repo.removeWorktree(cwd));
    await repo.emptyTrash();
  };

  engine.running.set(key, run);
  try {
    store.tx(() => {
      store.putTurn({
        id: turnId, companyId: company.id, agentId, cardId, taskId: null, job,
        startedAt: Date.now(), endedAt: null, outcome: null, error: null, usage: null,
      });
      if (isShown()) store.setActivity(agentId, { state: "thinking", detail: null, cardId, taskId: null });
    });
  } catch (error) {
    engine.running.delete(key);
    throw error;
  }
  run.done = work()
    .catch((error) => console.error(`Something went wrong around a turn (${job}):`, messageOf(error)))
    .finally(() => {
      engine.running.delete(key);
      if (engine.isStopped) return;
      if (isShown()) engine.rest(agentId);
      engine.poke();
    });
}
