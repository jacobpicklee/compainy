// Turns of somebody who works for no company: the basement's tech. They run on the same plan and
// with the same runner as everybody's, next to the cards and without taking a place from them.
// Nothing on the Mac or the network is opened to them.
import type { EngineStatus } from "../../shared/types.ts";
import { messageOf } from "../errors.ts";
import type { Access, RunResult } from "../runner/types.ts";
import { type Engine, failedTurn, type Run, type TurnRequest } from "./index.ts";

export interface ApartTurn {
  id: string;
  /** Like a company's id, for today's usage. */
  companyId: string;
  agentId: string;
  job: string;
  limits: { access: Access; maxTurns: number; maxUsd: number };
  request: TurnRequest;
}

export interface Plan {
  /** Why no turn may start now, if a plan limit is nearly used up. */
  pause(): EngineStatus["usagePause"];
  /** How much of the 5-hour window is used, if that's known. */
  used(): number | null;
  spentToday(companyId: string): number;
  /** Calls back when one of these may have changed. */
  listen(listener: () => void): () => void;
  /** Before the one retry after an error. */
  retryDelayMs: number;
  /** The server is going down: nothing starts any more. */
  isStopped(): boolean;
  /** Runs a turn and returns how to end it. `end` is called in a transaction, but not when the server stops. */
  start(turn: ApartTurn, end: (result: RunResult) => void, gone: () => void): () => void;
}

export function planOf(engine: Engine): Plan {
  const { store } = engine;
  return {
    pause: () => engine.usagePause(),
    used: () => engine.status().planUsage.five_hour?.utilization ?? null,
    spentToday: (companyId) => engine.todayUsd(companyId),
    listen: (listener) => engine.onStatus(listener),
    retryDelayMs: engine.retryDelayMs,
    isStopped: () => engine.isStopped,
    start({ id, companyId, agentId, job, limits: { access, maxTurns, maxUsd }, request }, end, gone) {
      const run: Run = { jobId: id, agentId, cardId: "", turnId: id, beside: true, cwd: request.cwd, abort: new AbortController(), lastSign: Date.now(), done: Promise.resolve() };
      store.putTurn({ id, companyId, agentId, cardId: null, taskId: null, job, startedAt: Date.now(), endedAt: null, outcome: null, error: null, usage: null });
      engine.running.set(id, run);
      const work = async () => {
        const result = await engine
          .runBounded(run, request, { access, maxTurns, maxBudgetUsd: maxUsd, allowedDomains: [], readPaths: [], writePaths: [], localPorts: [] })
          .catch(failedTurn);
        if (engine.isStopped) return;
        store.tx(() => {
          engine.recordTurn(run, result);
          end(result);
        });
      };
      run.done = work()
        .catch((error) => console.error(`Something went wrong around a turn (${job}):`, messageOf(error)))
        .finally(() => {
          engine.running.delete(id);
          gone();
          engine.poke();
        });
      return () => run.abort.abort();
    },
  };
}
