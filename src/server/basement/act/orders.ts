// The one way in for everything the basement does to the Mac, whoever asks: look at it, ask the
// policy, then run it, make a work order of it, or refuse it. And the owner's answers.
import type { ActionRequest, AnswerRequest, OrderItem, OrderState, Via, WorkOrder } from "../../../shared/basement.ts";
import { messageOf, Refusal } from "../../errors.ts";
import type { Hands, Prepared as Looked, Unlocked } from "../ops/index.ts";
import {
  checkAnswer, clean, decideAll, describe, describeOrder, grantOverride, isAutomatic, MAX_ITEMS, ORDER_TTL, prepare, say,
  type Asker, type Decision, type Env, type Found,
} from "../policy/index.ts";
import type { Line } from "./line.ts";
import { actorOf } from "./line.ts";
import type { Logbook } from "./logbook.ts";
import { type Around, foundOf } from "./look.ts";
import { newId, type Records } from "./records.ts";
import type { Runbook } from "./runbook.ts";
import type { Situation } from "./state.ts";
import type { Job, JobState, Order, Tables } from "./tables.ts";

/** How long a click waits for its result. What takes longer is told with an event. */
const WAIT = 25_000;
const MAX_PASSWORD = 1024;
/** Answered ones in the snapshot. */
const FEW = 20;

export interface Asking {
  asker: Asker;
  /** Why, in the tech's words. */
  why?: string;
  /** Which turn of the tech this is, for the limits of a turn. */
  turn?: string;
  /** The owner's "do it anyway". For one action, from the room. */
  override?: boolean;
  /** The logbook row this undoes. */
  undoes?: string;
  /** Whoever asked was stopped, so nothing comes of it any more. */
  signal?: AbortSignal;
}

/** What became of a proposal: each of its actions is in one of these. */
export interface Proposed {
  /** What was allowed, with its results if it's done already. */
  ran: WorkOrder | null;
  /** What waits for the owner. */
  waiting: WorkOrder[];
  refused: { text: string; why: string }[];
}

export interface From {
  via: "basement" | "discord";
  /** The browser is on this Mac, not on another device. */
  loopback?: boolean;
}

export interface OrdersOptions {
  tables: Tables;
  records: Records;
  logbook: Logbook;
  runbook: Runbook;
  hands: Hands;
  around: Around;
  env: Env;
  situation: Situation;
  line: Line;
  now: () => number;
}

interface LookedAt {
  request: ActionRequest;
  looked: Looked | null;
  found: Found;
  /** What the hands said when they looked, if it can't be done. */
  problem: string | null;
}

export class Orders {
  constructor(private options: OrdersOptions) {}

  // ---- For showing

  shown = (): WorkOrder[] => this.options.tables.shown(FEW).map((order) => this.view(order));

  get(id: string): WorkOrder {
    return this.view(this.order(id));
  }

  private order(id: string): Order {
    const order = this.options.tables.order(id);
    if (!order) throw new Refusal("That work order isn't there any more.", 404);
    return order;
  }

  private view({ hidden: _, turn: __, undoes: ___, asked: ____, ...order }: Order): WorkOrder {
    return { ...order, items: this.options.tables.jobs(order.id).map(itemOf) };
  }

  /** Writes an order anew after its jobs changed, or with what changed about it. */
  update(id: string, change: Partial<Order> = {}) {
    const { tables, records } = this.options;
    const old = this.order(id);
    const order: Order = { ...old, ...change, state: stateOf(tables.jobs(id)), rev: old.rev + 1 };
    tables.putOrder(order);
    if (!order.hidden) records.emit({ type: "basement.order", order: this.view(order) });
  }

  // ---- Asking for something

  /** The owner's requests are all or nothing: when one is refused, that is thrown and none is done. */
  async propose(requests: ActionRequest[], { asker, why = "", turn, override = false, undoes, signal }: Asking): Promise<Proposed> {
    const { tables, around, env, situation, records, line, now } = this.options;
    const byOwner = asker.who === "owner";
    if (requests.length > MAX_ITEMS) throw new Refusal(say("E_TOO_MANY", { n: MAX_ITEMS }), 400);
    if (override && (requests.length !== 1 || asker.who !== "owner" || asker.via !== "basement")) throw new Refusal("Protection can be overridden for one thing at a time, in the basement.", 400);
    await around.ready();
    const all: LookedAt[] = [];
    for (const request of requests) all.push(await this.look(request));
    around.fresh();

    if (signal?.aborted) throw new Refusal("You were stopped, so nothing was asked for.");
    const { proposed, ids, refusal } = tables.store.tx(() => {
      const hash = all[0]?.looked && prepare(all[0].request, env);
      const overrides = override && hash && "hash" in hash ? [grantOverride(hash.hash, now())] : [];
      const who: Asker = override && asker.who === "owner" ? { ...asker, confirmed: true } : asker;
      const result = decideAll(all, who, situation.now({ turn: turn ?? null, overrides }));
      if (result.refused) return { proposed: { ran: null, waiting: [], refused: [{ text: "All of it", why: result.refused.why }] }, ids: [], refusal: result.refused.why };
      const judged = all.map((one, i) => ({ ...one, decision: whatIsWrong(result.decisions[i]!, one.problem) }));
      const [bad, good] = [judged.filter(({ decision }) => decision.outcome === "refuse"), judged.filter(({ decision }) => decision.outcome !== "refuse")];
      const refused = bad.map((one) => this.refuse(one, asker, why));
      if (byOwner && bad.length) return { proposed: { ran: null, waiting: [], refused }, ids: [], refusal: refused[0]!.why };

      const about = { asker: who, why, turn: turn ?? null, undoes: undoes ?? null, overrideUntil: overrides[0]?.until ?? null };
      // One password or one yes for all of what the owner clicked, so it isn't done by halves.
      const asks = good.filter(({ decision }) => decision.outcome === "ask" || (byOwner && good.some((one) => one.decision.outcome === "ask")));
      const free = good.filter((one) => !asks.includes(one));
      const waiting = this.ask(asks, about);
      const ran = free.length ? this.make(free, about, "approved") : null;
      return { proposed: { ran: ran && this.view(ran), waiting, refused }, ids: ran ? tables.jobs(ran.id).map(({ id }) => id) : [], refusal: null };
    });
    if (byOwner && refusal) throw new Refusal(refusal);
    if (!ids.length) return proposed;
    await soon(line.add(ids));
    return { ...proposed, ran: this.get(proposed.ran!.id) };
  }

  private async look(request: ActionRequest): Promise<LookedAt> {
    const { env, hands } = this.options;
    const nothing: Found = { targets: [], bytes: 0 };
    const prepared = prepare({ action: request.action, params: request.params }, env);
    if ("code" in prepared) return { request, looked: null, found: nothing, problem: null };
    const whole = { action: prepared.action, params: prepared.params as Record<string, unknown> };
    try {
      const looked = await hands.prepare(whole);
      return { request: whole, looked, found: foundOf(looked), problem: null };
    } catch (error) {
      return { request: whole, looked: null, found: nothing, problem: messageOf(error) };
    }
  }

  private refuse({ request, found, decision, problem }: LookedAt & { decision: Decision }, asker: Asker, reason: string): { text: string; why: string } {
    const { env, logbook, records } = this.options;
    const { prepared, why, code } = decision;
    const text = prepared ? describe(prepared, found, env).text : String(request.action).slice(0, 60).replaceAll("_", " ");
    const via = viaOf(asker);
    logbook.write({ kind: "refusal", tool: prepared?.action ?? "unknown", tier: decision.tier, what: text, decision: "refused", by: via === "basement" ? "you" : via, result: why, ...(prepared && { actionHash: prepared.hash }), params: request.params, answer: { code, reason, problem } });
    records.happened({ ...actorOf({ proposedBy: via }), kind: "refused", text, result: why });
    if (code.startsWith("T3_") || code.startsWith("PROTECTED")) records.refused({ what: text, why, ...(decision.overridable && prepared && { request: { action: prepared.action, params: prepared.params as Record<string, unknown> } }) });
    if (code.startsWith("T3_") && asker.who !== "owner") records.notice("warn", `${asker.who === "tech" ? "The tech" : "A rule"} asked for something forbidden, and it wasn't done: ${text}. ${why}`, { print: false });
    return { text, why };
  }

  /** Makes a work order, but not of what waits already. */
  private ask(items: (LookedAt & { decision: Decision })[], about: About): WorkOrder[] {
    const { tables, records } = this.options;
    if (!items.length) return [];
    const hashes = new Set(items.map(({ decision }) => decision.prepared!.hash));
    const old = tables.pending().map((order) => ({ order, open: tables.jobs(order.id).filter(({ state }) => state === "waiting") }));
    let rest = items;
    const same: WorkOrder[] = [];
    if (about.asker.who === "owner") {
      // The owner's own click takes the place of what asked for the same.
      for (const { order, open } of old) if (open.every(({ prepared }) => hashes.has(prepared.hash))) this.close(order.id, open, "cancelled", "Asked for again");
    } else {
      const known = new Map(old.flatMap(({ order, open }) => open.map(({ prepared }) => [prepared.hash, order] as const)));
      same.push(...new Set(items.flatMap(({ decision }) => known.get(decision.prepared!.hash) ?? [])).values().map((order) => this.view(order)));
      rest = items.filter(({ decision }) => !known.has(decision.prepared!.hash));
    }
    if (!rest.length) return same;
    const order = this.view(this.make(rest, about, "waiting"));
    records.happened({ ...actorOf(order), kind: "order", text: `Work order: ${order.title}`, result: order.why || null });
    return [...same, order];
  }

  private make(items: (LookedAt & { decision: Decision })[], { asker, why, turn, undoes, overrideUntil }: About, state: "waiting" | "approved"): Order {
    const { tables, records, env, now } = this.options;
    const id = newId("wo");
    const jobs = items.map(({ looked, found, decision }): Job => {
      const { prepared, tier, localOnly, admin, canAlways, code, ruleId } = decision;
      const said = describe(prepared!, found, env);
      // The hands know the sizes and what is left out; for root, exactly what will run.
      const detail = [prepared!.action === "storage_clean" ? looked!.detail : said.detail, ...looked!.commands.map((command) => `runs as root: ${command.join(" ")}`)].join("\n");
      const automatic = state === "approved" && isAutomatic(decision);
      return {
        id: newId("it"), orderId: id, state, asker, turn, automatic, ruleId, prepared: prepared!, looked: looked!, found,
        words: { ...said, detail }, tier, localOnly, admin, canAlways, overrideUntil, code, bytes: found.bytes,
        by: state === "waiting" ? null : code === "OK_RULE" ? "rule" : code === "OK_AUTOPILOT" ? "autopilot" : "you", startedAt: null, result: null,
      };
    });
    const at = now();
    const about = describeOrder(jobs.map((job) => ({ action: job.prepared.action, words: job.words, tier: job.tier, localOnly: job.localOnly, admin: job.admin, frees: job.looked.frees, override: overrideUntil !== null })));
    const { by } = jobs[0]!;
    const ask = items.find(({ decision }) => decision.outcome === "ask")?.decision;
    // What the dial says is about the tech, not about the owner's own click.
    const because = !ask ? "" : asker.who === "owner" && ["ASK_OBSERVE", "ASK_LOCAL_ONLY"].includes(ask.code) ? say("ASK_TIER") : ask.why;
    const order: Order = {
      id, ...about, why: clean(why, 1000) || because, state: "pending", proposedBy: viaOf(asker), at, expiresAt: at + ORDER_TTL,
      answeredBy: by === "you" ? "basement" : by, rev: 1, hidden: jobs.every(({ automatic }) => automatic), asked: state === "waiting", turn, undoes,
    };
    tables.store.tx(() => {
      for (const job of jobs) tables.putJob(job);
      tables.putOrder((order.state = stateOf(jobs), order));
      if (!order.hidden) records.emit({ type: "basement.order", order: this.view(order) });
    });
    return order;
  }

  // ---- Answering

  /** The owner's yes or no. Two at once can't both count: each is checked and stored in one step. */
  async answer(id: string, { answer, items, always = false, rev }: AnswerRequest, from: From): Promise<WorkOrder> {
    await this.options.around.ready();
    const approved = this.store(id, { answer, items, always, rev }, from, false);
    await soon(this.options.line.add(approved));
    return this.get(id);
  }

  private check(id: string, { answer, items, always, rev }: AnswerRequest, { via, loopback = false }: From, passwordOk: boolean) {
    const jobs = this.options.tables.jobs(id);
    const order = this.order(id);
    const open = jobs.map((job) => ({ id: job.id, action: job.prepared.action, open: job.state === "waiting", localOnly: job.localOnly, admin: job.admin, canAlways: job.canAlways, bytes: job.bytes }));
    const checked = checkAnswer({ ...order, items: open }, { answer, ...(items && { items }), ...(always && { always }), rev, via, loopback, passwordOk }, this.options.situation.now());
    if (checked.refused) throw new Refusal(checked.refused.why);
    return { ...checked, order, jobs };
  }

  /** Returns the jobs that may run now. */
  private store(id: string, answer: AnswerRequest, from: From, passwordOk: boolean): string[] {
    const { tables, records, runbook, now } = this.options;
    return tables.store.tx(() => {
      const { approve, deny, order, jobs } = this.check(id, answer, from, passwordOk);
      const { via } = from;
      const by = via === "basement" ? "you" : via;
      for (const job of jobs.filter(({ id }) => approve.includes(id))) {
        if (answer.always) runbook.always(job, via);
        const until = job.overrideUntil === null ? null : grantOverride(job.prepared.hash, now()).until;
        tables.putJob({ ...job, state: "approved", by, overrideUntil: until, asker: { who: "owner", via, confirmed: true, loopback: from.loopback ?? false } });
      }
      // In the room the ticks say it all: what isn't ticked is left out. On Discord there are none, so the rest goes on waiting.
      const left = answer.answer === "approve" && answer.items && via === "basement" ? jobs.filter(({ id, state }) => state === "waiting" && !approve.includes(id)) : [];
      this.deny(jobs.filter(({ id }) => deny.includes(id)), "denied", "You said no", by);
      this.deny(left, "denied", "Left out", by);
      this.update(id, { answeredBy: via });
      const said = approve.length ? (left.length || approve.length < jobs.length ? `Approved ${approve.length} of ${jobs.length}` : "Approved") : "Denied";
      records.happened({ who: "you", via, kind: "order", text: `${said}: ${order.title}`, result: null });
      if (approve.length && via === "discord") records.notice("info", `Approved on Discord: ${order.title}`, { print: false });
      return approve;
    });
  }

  private deny(jobs: Job[], state: "denied" | "expired" | "cancelled", result: string, by: Via | "you") {
    const { tables, logbook } = this.options;
    for (const job of jobs) {
      tables.putJob({ ...job, state, by, result });
      logbook.write({ kind: "order", tool: job.prepared.action, tier: job.tier, what: job.words.text, decision: "denied", by, result, actionHash: job.prepared.hash, params: job.prepared.params, answer: { order: job.orderId, state } });
    }
  }

  private close(id: string, open: Job[], state: "expired" | "cancelled", why: string) {
    this.deny(open, state, why, viaBy(this.order(id).proposedBy));
    this.update(id);
  }

  // ---- For the tech

  /** Those of the tech that wait for the owner. */
  waiting = (): WorkOrder[] => this.options.tables.pending().filter(({ proposedBy }) => proposedBy === "tech").map((order) => this.view(order));

  /** The tech takes back what they asked for, as long as nobody has answered. */
  withdraw(id: string, why: string): WorkOrder {
    const { tables, records } = this.options;
    const order = this.order(id);
    if (order.proposedBy !== "tech") throw new Refusal("You can only take back a work order of your own.", 403);
    if (order.state !== "pending") throw new Refusal(say("ANSWERED", { state: order.state }));
    return tables.store.tx(() => {
      this.close(id, tables.jobs(id).filter(({ state }) => state === "waiting"), "cancelled", clean(why, 300));
      records.happened({ who: "tech", via: "tech", kind: "order", text: `Took back: ${order.title}`, result: clean(why, 300) });
      return this.get(id);
    });
  }

  /** The tech was stopped: what a rule or autopilot allowed in this turn and hasn't begun isn't done. The owner's own yes stands. */
  dropAutomatic(turn: string) {
    const { tables, line } = this.options;
    for (const { id, state, automatic } of tables.jobsOf(turn)) if (automatic && state === "approved") line.notRun(id, "The tech was stopped before this ran.");
  }

  /** Those that nobody answered in time. */
  expire() {
    const { tables, records, now } = this.options;
    for (const order of tables.pending()) {
      if (now() < order.expiresAt) continue;
      tables.store.tx(() => {
        this.close(order.id, tables.jobs(order.id).filter(({ state }) => state === "waiting"), "expired", "Nobody answered in time");
        records.happened({ who: "basement", via: null, kind: "order", text: `Expired: ${order.title}`, result: null });
      });
    }
  }

  // ---- The admin password

  /**
   * Approves an order that needs the admin password, and runs it. The password is these bytes and
   * nothing else, and they are overwritten whatever happens. It never gets into an error, the log,
   * an event or the logbook.
   */
  async answerWithPassword(id: string, password: Uint8Array, { rev, items }: Pick<AnswerRequest, "rev" | "items">, from: From & { via: "basement" }): Promise<WorkOrder> {
    const { situation, hands, line } = this.options;
    let unlocked: Unlocked | null = null;
    let mine = false;
    try {
      const answer: AnswerRequest = { answer: "approve", rev, ...(items && { items }) };
      if (!this.order(id).admin) throw new Refusal("This work order doesn't need the admin password.", 400);
      // Before the password is tried: a wrong one counts.
      this.check(id, answer, from, true);
      if (situation.adminRunning) throw new Refusal(say("SUDO_BUSY"));
      situation.adminRunning = mine = true;
      if (!password.length || password.length > MAX_PASSWORD) throw new Refusal("Type the admin password, on one line.", 400);
      await this.options.around.ready();
      unlocked = await hands.unlock(password);
      this.tried(id, unlocked);
      if (!unlocked.ok) throw new Refusal(unlocked.said, unlocked.why === "wrong" || unlocked.why === "locked" ? 403 : 409);
      await line.add(this.store(id, answer, from, true), unlocked.session);
      return this.get(id);
    } finally {
      password.fill(0);
      if (unlocked?.ok) await unlocked.session.close();
      if (mine) situation.adminRunning = false;
    }
  }

  /** Writes down that a password was tried, and how that ended. */
  private tried(orderId: string, unlocked: Unlocked) {
    const { situation, logbook, records, tables } = this.options;
    situation.block(unlocked.ok ? null : unlocked.why === "no password needed" ? "no_password" : unlocked.why === "not an admin" ? "not_admin" : null);
    tables.store.tx(() => {
      const wrong = !unlocked.ok && unlocked.wrong !== undefined ? { wrong: unlocked.wrong } : {};
      logbook.write({ kind: "password", tool: "admin_password", tier: "T2", what: "The admin password was typed", decision: unlocked.ok ? "allowed" : "failed", by: "you", result: unlocked.ok ? "It was right." : unlocked.said, more: wrong });
      if (unlocked.ok) return;
      const about = unlocked.wrong === undefined ? {} : { wrongPassword: { orderId, n: unlocked.wrong } };
      if (unlocked.why === "locked") records.notice("crit", `A wrong admin password was typed 3 times in the basement. ${unlocked.said}`, about);
      else if (unlocked.why === "wrong") records.notice("warn", unlocked.said, about);
    });
  }

  // ---- Undoing

  async undo(auditId: string, { loopback = false }: { loopback?: boolean } = {}): Promise<WorkOrder> {
    const { logbook, tables, now } = this.options;
    const undoable = logbook.undoable(auditId);
    if (!undoable) throw new Refusal("There is nothing to undo there.", 404);
    const { row, request } = undoable;
    if (row.undone) throw new Refusal("That was undone already.");
    if (row.undo?.until && row.undo.until < now()) throw new Refusal("It's too late to undo that.");
    const under = [...tables.pending(), ...[...tables.jobsIn("approved"), ...tables.jobsIn("running")].map(({ orderId }) => this.order(orderId))].find(({ undoes }) => undoes === auditId);
    if (under) return this.view(under);
    const { ran, waiting } = await this.propose([request], { asker: { who: "owner", via: "basement", confirmed: true, loopback }, undoes: auditId });
    return (ran ?? waiting[0])!;
  }
}

type About = { asker: Asker; why: string; turn: string | null; undoes: string | null; overrideUntil: number | null };

/** What the hands say wins over the policy's guess, which had less to go by. But not over what is forbidden, protected or paused. */
function whatIsWrong(decision: Decision, problem: string | null): Decision {
  if (problem === null || (decision.outcome === "refuse" && !["E_INVALID_PARAMS", "STALE_PROCESS"].includes(decision.code))) return decision;
  return { ...decision, outcome: "refuse", code: "E_INVALID_PARAMS", why: problem, overridable: false, notice: false };
}

const viaOf = (asker: Asker): Via => (asker.who === "owner" ? asker.via : asker.who);
const viaBy = (via: Via) => (via === "basement" ? ("you" as const) : via);

/** Waits for it, but not for ever: a click shouldn't hang on a long clean-up. */
async function soon(work: Promise<void>) {
  let timer: Timer | undefined;
  await Promise.race([work, new Promise((resolve) => (timer = setTimeout(resolve, WAIT)))]);
  clearTimeout(timer);
}

const itemOf = (job: Job): OrderItem => ({
  id: job.id, action: job.prepared.action, text: job.words.text, detail: job.words.detail, tier: job.tier, frees: job.looked.frees,
  localOnly: job.localOnly, admin: job.admin, result: job.result, state: job.state === "waiting" ? "pending" : job.state, canAlways: job.canAlways,
});

/** What an order is, from what is on it. As long as something waits, it can be answered. */
export function stateOf(jobs: Pick<Job, "state">[]): OrderState {
  const has = (state: JobState) => jobs.some((job) => job.state === state);
  if (has("waiting")) return "pending";
  if (has("running")) return "running";
  if (has("approved")) return has("done") || has("failed") ? "running" : "approved";
  return (["failed", "done", "denied", "expired"] as const).find(has) ?? "cancelled";
}
