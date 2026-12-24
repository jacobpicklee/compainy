// Everything the policy wants to know, as it is at this moment.
import type { Admin, Env, GuardedSet, Machine, Override, State } from "../policy/index.ts";
import { removes } from "../policy/index.ts";
import type { Hands } from "../ops/index.ts";
import type { Records } from "./records.ts";
import type { Runbook } from "./runbook.ts";
import type { Tables } from "./tables.ts";

const HOUR = 60 * 60_000, DAY = 24 * HOUR;

export interface StateOptions {
  tables: Tables;
  records: Records;
  runbook: Runbook;
  hands: Hands;
  env: Env;
  guarded: () => GuardedSet;
  machine: () => Machine;
  now: () => number;
}

export class Situation {
  /** One password, one batch: nobody else's may run meanwhile. */
  adminRunning = false;
  /** What sudo said the last time, which is asked again after an hour. */
  private blocked: { why: "no_password" | "not_admin"; until: number } | null = null;

  constructor(private options: StateOptions) {}

  block(why: "no_password" | "not_admin" | null) {
    this.blocked = why && { why, until: this.options.now() + HOUR };
  }

  admin(): Admin {
    const now = this.options.now();
    const { lockedUntil } = this.options.hands.sudoState();
    if (lockedUntil !== null && lockedUntil > now) return { can: false, why: "locked", until: lockedUntil };
    return this.blocked && this.blocked.until > now ? { can: false, why: this.blocked.why } : { can: true };
  }

  /** `except` is the job that is decided about, which mustn't count against itself. */
  now({ turn = null, except, overrides = [] }: { turn?: string | null; except?: string; overrides?: Override[] } = {}): State {
    const { tables, records, runbook, env, guarded, machine, now } = this.options;
    const at = now();
    const jobs = new Map([...tables.jobsSince(at - DAY), ...tables.jobsIn("approved")].map((job) => [job.id, job]));
    if (except) jobs.delete(except);
    const automatic = [...jobs.values()].filter((job) => job.automatic);
    const mine = turn === null ? [] : tables.jobsOf(turn).filter(({ id }) => id !== except);
    return {
      now: at,
      mode: records.mode(),
      paused: records.paused(),
      env,
      guarded: guarded(),
      overrides,
      rules: runbook.all(),
      admin: this.admin(),
      counts: {
        runActions: mine.filter(({ state, startedAt }) => state === "approved" || startedAt !== null).length,
        runPending: new Set(mine.flatMap(({ state, orderId }) => (state === "waiting" ? [orderId] : []))).size,
        dayAuto: automatic.length,
        dayBytes: [...jobs.values()].reduce((sum, { prepared, bytes }) => sum + (removes(prepared.action) ? bytes : 0), 0),
        ruleDay: Object.fromEntries(Map.groupBy(automatic.filter(({ ruleId }) => ruleId), ({ ruleId }) => ruleId!).entries().map(([id, ran]) => [id, ran.length])),
        adminRunning: this.adminRunning,
      },
      machine: machine(),
      localOnlyLoopback: records.settings().localOnlyLoopback,
    };
  }
}
