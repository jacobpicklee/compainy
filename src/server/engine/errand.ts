// An assignment for one turn aside from the cards, such as decorating the office. It lives in
// the store until it's done, and gets a second turn if the first brings nothing.
import type { Company } from "../../shared/types.ts";
import type { RunResult } from "../runner/types.ts";
import { type Aside, startAside } from "./aside.ts";
import type { Engine, Run, TurnRequest } from "./index.ts";
import { cap } from "./prompts.ts";
import { checkRun, STOP, type ToolMaker, toolMaker } from "./tools.ts";

export interface Errand {
  id: string;
  /** Turns that ended without a result. */
  failures: number;
  notBefore: number;
  session: string | null;
  /** The session has been given the whole assignment. */
  prompted: boolean;
  /** Why this isn't the first turn. */
  note: string | null;
}

export const newErrand = (): Errand => ({ id: crypto.randomUUID(), failures: 0, notBefore: 0, session: null, prompted: false, note: null });

interface Work extends Omit<Aside, "beside"> {
  /** Who does it and what they hand in, such as "The designer" and "a theme". */
  who: string;
  what: string;
  /** Tools come from `tool`, which refuses calls that are too late. The one that hands in calls `finish` in a transaction. */
  request: (tool: ToolMaker, finish: () => string, run: Run) => Promise<Omit<TurnRequest, "cwd" | "onActivity" | "onSession" | "resumeSessionId">>;
  /** What to say to a session that knows the assignment already. */
  carryOn: string;
  again?: () => void;
  failed: (problem: string) => void;
}

/** Nobody wants it any more, so its turn stops. Call inside a transaction. */
export function dropErrand(engine: Engine, key: string) {
  engine.store.set(key, null);
  engine.running.get(key)?.abort.abort();
}

/** Starts the turn for the errand that is stored under `key`. */
export function startErrand(engine: Engine, company: Company, { who, what, request, carryOn, again, failed, ...aside }: Work) {
  const { store } = engine;
  const { key } = aside;
  const errand = store.get<Errand>(key)!;
  /** Null once the work was handed in, however the turn ends after that, or when nobody wants it any more. */
  const current = () => {
    const now = store.get<Errand>(key);
    return now?.id === errand.id ? now : null;
  };

  const ask = async (run: Run) => {
    const check = () => {
      checkRun(engine, run);
      if (!current()) throw new Error(`You've already handed in ${what}. End your turn now.`);
    };
    const finish = () => {
      store.set(key, null);
      setTimeout(() => run.abort.abort(), engine.graceMs).unref();
      return STOP;
    };
    const { session, prompted, note } = errand;
    const wanted = await request(toolMaker(run, check), finish, run);
    return {
      ...wanted,
      prompt: session && prompted ? `${note} ${carryOn}` : wanted.prompt + (note ? `\n\n# Note\n\n${note}` : ""),
      resumeSessionId: session,
      onSession: (sessionId: string) => {
        const now = current();
        if (now) store.set(key, { ...now, session: sessionId });
      },
    };
  };

  startAside(engine, company, aside, ask, (result: RunResult) => {
    const now = current();
    if (!now) return;
    const broke = result.outcome === "error" || result.outcome === "aborted";
    const heard = result.usage.outputTokens > 0;
    // The old session may be what's broken. The runner gives none back when it can't be used again.
    const session = broke && (!heard || result.sessionId === null) ? null : now.session;
    const retry = (patch: Partial<Errand>) => {
      store.set(key, { ...now, session, prompted: session !== null && (now.prompted || heard), ...patch });
      again?.();
    };
    if (result.outcome === "rate_limited") return retry({ note: "You were stopped by a usage limit, which has reset." });

    const [note, problem] = {
      completed: [`Your turn ended without ${what}.`, `${who} tried twice and didn't hand in ${what}.`],
      max_turns: ["You reached the limit for one turn. This is the last extension.", `${who} tried twice and needed more steps than allowed.`],
      budget: ["You reached the limit for one turn. This is the last extension.", `${who} tried twice and reached the cost limit for this job.`],
      error: ["The last turn was cut off by an error.", `It went wrong twice. The last error: ${cap(result.error ?? "unknown", 500)}`],
      aborted: ["The last turn was cut off.", `${who} tried twice and stopped responding.`],
    }[result.outcome] as [string, string];
    if (now.failures < 1) return retry({ failures: 1, note, notBefore: broke ? Date.now() + engine.retryDelayMs : 0 });
    store.set(key, null);
    failed(problem);
  });
}
