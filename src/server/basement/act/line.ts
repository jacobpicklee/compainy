// Runs what may run, one thing at a time. Right before each, the policy is asked again with what
// is true by then, and it's written down that it runs now. After a crash, what was cut off is
// found in the journal: the job says "running" and nobody is running it.
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { AuditRow, Tier } from "../../../shared/basement.ts";
import { messageOf } from "../../errors.ts";
import type { Hands, Outcome, SudoSession } from "../ops/index.ts";
import { clean, recheck, removes, say, START_GRACE, undoRequest, undoWindow, type GuardedSet } from "../policy/index.ts";
import { type Entry, type Logbook, shortened } from "./logbook.ts";
import type { Around } from "./look.ts";
import type { Records } from "./records.ts";
import type { Situation } from "./state.ts";
import type { Job, Order, Tables } from "./tables.ts";

const TIERS: Tier[] = ["T0", "T1-read", "T1", "T2", "T3"];
const NOT_ANY_MORE = "It isn't what you said yes to any more, so nothing was done. Ask for it again.";
/** When these are done twice, it's as if they were done once. So what was cut off can just run again. */
const AGAIN = new Set(["app_launch", "app_quit", "startup_disable", "startup_enable"]);

export interface LineOptions {
  tables: Tables;
  records: Records;
  logbook: Logbook;
  hands: Hands;
  around: Around;
  guarded: () => GuardedSet;
  situation: Situation;
  /** Writes the order anew after its jobs changed, and tells about it. */
  update: (orderId: string) => void;
  /** Something was done, or may have been. */
  after: (job: Job) => void;
  /** Where the long list of background items goes. */
  listFile: string;
  now: () => number;
}

export class Line {
  private queue: Promise<unknown> = Promise.resolve();
  private stopping = false;

  constructor(private options: LineOptions) {}

  /** Runs these after everything that is in the line already. With a session, they stop at the first that fails. */
  add(ids: string[], session?: SudoSession): Promise<void> {
    const next = this.queue.then(async () => {
      for (const [i, id] of ids.entries()) {
        await this.run(id, session);
        if (!session || this.options.tables.job(id)?.state === "done") continue;
        for (const rest of ids.slice(i + 1)) this.notRun(rest, "Not run, because the one before it didn't work.");
        return;
      }
    });
    this.queue = next.catch((error) => console.error("Something in the basement's line failed:", error));
    return next;
  }

  /** What was approved and couldn't start, such as while the basement was paused. */
  resume = () => this.add(this.options.tables.jobsIn("approved").filter(({ admin }) => !admin).map(({ id }) => id));

  /** Waits for the one that runs. The others run after the next start. */
  async stop() {
    this.stopping = true;
    await Promise.race([this.queue, Bun.sleep(10_000)]);
  }

  private async run(id: string, session?: SudoSession) {
    const { tables, records, hands, around, situation, now, update } = this.options;
    const job = tables.job(id);
    // Undone or run by somebody else meanwhile, or left for the next start.
    if (job?.state !== "approved" || this.stopping) return;
    const { prepared } = job;
    if (records.paused()) return job.admin ? this.notRun(id, say("PAUSED")) : undefined;
    if (now() > tables.order(job.orderId)!.expiresAt + START_GRACE) return this.notRun(id, say("EXPIRED"));
    try {
      around.fresh();
      const why = tables.store.tx(() => {
        const overrides = job.overrideUntil === null ? [] : [{ hash: prepared.hash, until: job.overrideUntil, used: false }];
        const { params, action, hash } = prepared;
        const decision = recheck({ action, params }, job.found, job.asker, situation.now({ turn: job.turn, except: id, overrides }), job.automatic);
        if (decision.outcome !== "allow") return decision.why;
        const elsewhere = decision.localOnly && !job.localOnly && job.by !== "you";
        if (decision.prepared?.hash !== hash || TIERS.indexOf(decision.tier) > TIERS.indexOf(job.tier) || elsewhere) return NOT_ANY_MORE;
        tables.putJob({ ...job, state: "running", startedAt: now() });
        update(job.orderId);
        return null;
      });
      if (why) return this.notRun(id, why);
      const beforeStep = () => {
        if (records.paused()) throw new Error("The basement was paused.");
        const [hit] = job.overrideUntil !== null || prepared.action === "app_launch" ? [] : this.options.guarded().match(job.found.targets);
        if (hit) throw new Error(say("STALE_PROTECTED"));
      };
      this.ended(id, await hands.run(job.looked, { beforeStep, ...(session && { sudo: session }) }));
    } catch (error) {
      console.error(`The basement couldn't do ${prepared.action}:`, error);
      this.ended(id, { ok: false, partial: false, said: `That went wrong: ${messageOf(error)}`, why: "failed", changed: {}, undo: null });
    }
  }

  /** It was approved, but nothing was done. */
  notRun(id: string, why: string) {
    const { tables, update } = this.options;
    tables.store.tx(() => {
      const job = tables.job(id);
      if (job?.state !== "approved") return;
      tables.putJob({ ...job, state: "failed", bytes: 0, result: why });
      this.write(job, "failed", why, null, {});
      update(job.orderId);
    });
  }

  private ended(id: string, outcome: Outcome) {
    const { tables, records, logbook, update, after, now } = this.options;
    const job = tables.job(id)!;
    const { action } = job.prepared;
    const { ok, partial, changed, commands, pretend } = outcome;
    let result = clean(outcome.said, 1000);
    if (outcome.output) result += ` ${this.keepList(outcome.output)}`;
    const window = undoWindow(action);
    // With pretend agents nothing happened, but opening an app again can be pretended, too.
    const undo = outcome.undo ?? (pretend && (action === "app_quit" || action === "app_launch") ? { label: action === "app_quit" ? "Open it again" : "Quit it again", request: undoRequest(job.prepared, {})!, until: null } : null);
    const ended: Job = {
      ...job, state: ok ? "done" : "failed", result,
      // What may have been removed counts as removed.
      bytes: removes(action) && !pretend && (ok || partial || outcome.why === "timeout") ? job.bytes : 0,
    };
    tables.store.tx(() => {
      tables.putJob(ended);
      const row = this.write(ended, ok ? "done" : "failed", result, undo && { label: undo.label, request: undo.request, until: window === null ? undo.until : now() + window }, {
        ...changed, ...(commands && { commands }), ...(outcome.why && { why: outcome.why }), ...(outcome.output && { output: shortened(outcome.output) }),
      });
      const order = tables.order(job.orderId)!;
      if (ok && order.undoes) logbook.undone(order.undoes);
      if (job.automatic) records.notice(ok ? "info" : "warn", `${job.words.text}, ${job.by === "rule" ? "by your rule" : "on autopilot"}. ${result}${row.undo ? " Undo is in the logbook." : ""}`, { print: false });
      update(job.orderId);
    });
    after(ended);
  }

  private keepList(text: string): string {
    const { listFile } = this.options;
    mkdirSync(dirname(listFile), { recursive: true, mode: 0o700 });
    writeFileSync(listFile, text, { mode: 0o600 });
    chmodSync(listFile, 0o600);
    return `The list is in ${listFile}.`;
  }

  /** The row in the logbook and the line on the printer. */
  private write(job: Job, state: "done" | "failed", result: string, undo: Entry["undo"], more: object): AuditRow {
    const { logbook, records, tables } = this.options;
    const order = tables.order(job.orderId)!;
    const row = logbook.write({
      kind: "action", tool: job.prepared.action, tier: job.tier, what: job.words.text, by: job.by ?? "you",
      decision: state === "failed" ? "failed" : job.automatic || !order.asked ? "allowed" : "approved",
      result, actionHash: job.prepared.hash, params: job.prepared.params, answer: { by: job.by, code: job.code, ruleId: job.ruleId, order: order.id }, more, undo,
    });
    records.happened({ ...actorOf(order), kind: "done", text: job.words.text, result });
    return row;
  }

  /** Finishes or marks what a crash cut off. Before anything new runs. */
  async recover() {
    const { tables, hands, records, update } = this.options;
    for (const job of tables.jobsIn("running")) {
      const { action } = job.prepared;
      const settled = await hands.settled(job.looked);
      if (settled === "done") {
        this.ended(job.id, { ok: true, partial: false, said: "It was done, although compAIny stopped meanwhile.", changed: {}, undo: recovered(job) });
      } else if (settled === "not done" && !job.admin && job.overrideUntil === null && AGAIN.has(action)) {
        tables.store.tx(() => {
          tables.putJob({ ...job, state: "approved", startedAt: null });
          update(job.orderId);
        });
      } else {
        this.ended(job.id, { ok: false, partial: true, said: say("INTERRUPTED"), why: "stopped", changed: {}, undo: null });
        records.notice("warn", `${job.words.text}: ${say("INTERRUPTED")}`);
      }
    }
    // The password for these is gone.
    for (const job of tables.jobsIn("approved")) if (job.admin) this.notRun(job.id, "compAIny stopped before this ran. Approve it again if it's still needed.");
    return this.resume();
  }
}

function recovered(job: Job): Outcome["undo"] {
  const request = undoRequest(job.prepared, {});
  return request && { label: `Undo: ${job.words.text}`, request, until: null, admin: false };
}

export const actorOf = ({ proposedBy }: Pick<Order, "proposedBy">) => ({
  who: proposedBy === "tech" ? ("tech" as const) : proposedBy === "basement" || proposedBy === "discord" ? ("you" as const) : ("basement" as const),
  via: proposedBy,
});
