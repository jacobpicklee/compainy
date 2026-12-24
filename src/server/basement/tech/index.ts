// Ozzie, the tech: an agent with no team, no card, no files and no commands, only the basement's
// tools. He has one conversation with the owner, from the room and from Discord. What he still has
// to answer lives in the store until he has, so a restart loses nothing.
//
// A turn starts when the owner says something, or when a work order of his was answered and has
// run. There is one at a time, and none while the basement is paused, the plan is nearly used up
// or his budget for the day is spent.
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { BASEMENT, type BasementEventBody, type Said, type Tech as Shown, TECH, TECH_NAME, type TechState, type WorkOrder } from "../../../shared/basement.ts";
import { Refusal } from "../../errors.ts";
import type { Plan } from "../../engine/apart.ts";
import type { RunResult } from "../../runner/types.ts";
import type { Store } from "../../store.ts";
import { newId } from "../act/records.ts";
import type { Basement } from "../index.ts";
import { actingTools } from "./act.ts";
import { kitFor, type Turn } from "./kit.ts";
import { MAX_MESSAGE, MAX_REPLY, RECAP, TECH_LIMITS, TURN_MS } from "./limits.ts";
import { lookingTools } from "./look.ts";
import { notingTools } from "./notes.ts";
import { isOver } from "./order.ts";
import { TECH_SYSTEM_PROMPT, turnPrompt } from "./prompt.ts";
import { Talk } from "./talk.ts";

const IDLE = "Watching the racks";
/** So long he's seen doing something, even if it took no time. */
const SEEN_MS = 2500;

interface Running {
  id: string;
  messages: Said[];
  news: string[];
  /** Where the answer goes. */
  via: Said["via"];
  abort: AbortController;
  /** Hung up on, or the server took too long to hear from him. */
  over: boolean;
  tookTooLong: boolean;
}
type Hold = { kind: "paused" | "usage" | "budget"; doing: string; why: string; until: number | null };

export interface TechOptions {
  store: Store;
  basement: Basement;
  /** compAIny's data folder. */
  data: string;
  /** The owner's home folder. */
  home: string;
  /** Without it there is nobody to answer. */
  plan?: Plan | undefined;
  probe?: () => Promise<string>;
  /** For the tests. */
  turnMs?: number;
}

export class Tech {
  private talk: Talk;
  private running: Running | null = null;
  private now: { state: TechState; doing: string } = { state: "idle", doing: IDLE };
  private actingSince = 0;
  private calming: Timer | null = null;
  private told = "";
  private timer: Timer | null = null;
  private poked = false;
  private started = false;
  private ends: (() => void)[] = [];

  constructor(private options: TechOptions) {
    this.talk = new Talk(options.store);
  }

  private get acting() {
    return this.options.basement.acting;
  }

  start() {
    const { plan } = this.options;
    if (!plan) return;
    this.started = true;
    // After the others have heard the event, or theirs would come in the wrong order.
    this.ends = [this.acting.listen((body) => queueMicrotask(() => this.started && this.hear(body))), plan.listen(() => this.poke())];
    for (const id of this.talk.kept.following) this.lookAt(id);
    this.poke();
  }

  /** The engine stops his turn, and he starts it again after the next start. */
  close() {
    this.started = false;
    for (const end of this.ends) end();
    if (this.timer) clearTimeout(this.timer);
    if (this.calming) clearTimeout(this.calming);
  }

  // ---- For the room and Discord

  /** Puts down what the owner says. The answer comes later, as another `basement.said`. */
  say(text: string, via: "basement" | "discord"): Said {
    const words = text.trim();
    if (!this.options.plan) throw new Refusal(`${TECH_NAME} isn't here right now.`, 503);
    if (!words) throw new Refusal("There is nothing in that message.", 400);
    if (words.length > MAX_MESSAGE) throw new Refusal(`That's too long for one message. Keep it under ${MAX_MESSAGE.toLocaleString("en-US")} characters.`, 400);
    const said: Said = { id: newId("s"), at: Date.now(), from: "you", text: words, via };
    this.options.store.tx(() => {
      // If he can't begin, it's told again that he is idle: Discord shows him typing until then.
      this.told = "";
      this.put(said);
      this.talk.change({ messages: [...this.talk.kept.messages, said] });
    });
    this.poke();
    return said;
  }

  newConversation(via: "basement" | "discord") {
    this.options.store.tx(() => {
      this.end();
      this.talk.clear();
      this.acting.records.emit({ type: "basement.newConversation" });
      this.acting.records.happened({ who: "you", via, kind: "done", text: `Started a new conversation with ${TECH_NAME}`, result: null });
    });
    this.poke();
  }

  /** Ends his turn now. What runs already finishes; nothing else of his begins. */
  stop() {
    this.options.store.tx(() => {
      if (this.end()) this.acting.records.happened({ who: "you", via: null, kind: "done", text: `Hung up on ${TECH_NAME}`, result: "He stopped." });
    });
    this.poke();
  }

  shown(): Shown {
    const used = this.options.plan?.used() ?? null;
    return { name: TECH_NAME, ...this.now, model: this.acting.records.settings().model, usage: used === null ? null : Math.round(used * 100) / 100 };
  }
  said = () => this.talk.said();

  // ---- What happens in the basement

  private hear(body: BasementEventBody) {
    if (body.type === "basement.order") this.wentOn(body.order);
    else if (body.type === "basement.mode") {
      if (body.paused) this.options.store.tx(() => this.end());
      this.poke();
    } else if (body.type === "basement.settings") this.poke();
    // Work orders that never waited make no events of their own.
    else if (body.type === "basement.happening" && body.happening.kind === "done") for (const id of this.talk.kept.following) this.lookAt(id);
  }

  private wentOn(order: WorkOrder) {
    // What the owner took over themselves, or he took back, is no news.
    if (order.proposedBy === "tech" && isOver(order) && order.state !== "cancelled") this.news(order);
    if (order.proposedBy === "tech") this.poke();
  }

  private lookAt(id: string) {
    let order: WorkOrder | null = null;
    try {
      order = this.acting.order(id);
    } catch {
      // It's gone, so there is nothing to tell either.
    }
    if (order && !isOver(order)) return;
    this.options.store.tx(() => {
      this.talk.change({ following: this.talk.kept.following.filter((other) => other !== id) });
      if (order) this.news(order);
    });
    this.poke();
  }

  private news(order: WorkOrder) {
    const { news } = this.talk.kept;
    // A no, or no answer at all, needs none either. He hears it with whatever comes next.
    const wakes = order.state === "done" || order.state === "failed";
    this.talk.change({ news: [...news.filter((one) => one.order.id !== order.id), { order, at: Date.now(), wakes }] });
  }

  // ---- Turns

  private poke() {
    if (this.poked || !this.started) return;
    this.poked = true;
    queueMicrotask(() => {
      this.poked = false;
      if (!this.started || this.options.plan!.isStopped()) return;
      try {
        this.tick();
      } catch (error) {
        console.error("The tech couldn't start, trying again shortly:", error);
        this.wakeAt(Date.now() + 5000);
      }
    });
  }

  private wakeAt(at: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poke(), Math.min(Math.max(at - Date.now(), 0) + 5, 60 * 60_000));
  }

  /** Why he may not work now. */
  private hold(): Hold | null {
    const plan = this.options.plan!;
    const { records } = this.acting;
    if (records.paused()) return { kind: "paused", doing: "Paused by you", why: "The basement is paused.", until: null };
    const pause = plan.pause();
    if (pause) return { kind: "usage", doing: "Waiting for your plan's limit to reset", why: pause.reason, until: pause.until };
    const { dailyBudgetUsd } = records.settings();
    if (plan.spentToday(BASEMENT) >= dailyBudgetUsd) return { kind: "budget", doing: "Done for today: his budget is used up", why: `My budget for today, $${dailyBudgetUsd}, is used up. You can raise it in the basement's settings.`, until: new Date().setHours(24, 0, 0, 0) };
    return null;
  }

  private tick() {
    if (this.running) return this.show();
    const { messages, news, notBefore, held } = this.talk.kept;
    const hold = this.hold();
    const wanted = messages.length > 0 || news.some(({ wakes }) => wakes);
    if (hold) {
      this.rest(wanted || hold.kind === "paused" ? hold.doing : IDLE);
      if (hold.until) this.wakeAt(hold.until);
      if (messages.length && held !== hold.kind) this.explain(hold, messages);
      return;
    }
    if (wanted && notBefore <= Date.now()) return this.begin();
    this.rest();
    if (wanted) this.wakeAt(notBefore);
  }

  /** The owner is told once why no answer comes yet. The room says itself that it's paused. */
  private explain({ kind, why, until }: Hold, messages: Said[]) {
    const { via } = messages.at(-1)!;
    this.options.store.tx(() => {
      this.talk.change({ held: kind });
      if (kind === "paused" && via !== "discord") return;
      const at = until === null ? null : new Date(until);
      const day = at && at.toDateString() !== new Date().toDateString() ? ` on ${at.toLocaleDateString("en-US", { month: "short", day: "numeric" })}` : "";
      const then = at ? `I'll answer after ${at.toLocaleTimeString("en-US", { hour: "2-digit", minute: "2-digit", hourCycle: "h23" })}${day}.` : "I'll answer when you let it go on.";
      this.put({ id: newId("s"), at: Date.now(), from: "tech", text: `${why} ${then}`, via });
    });
  }

  private begin() {
    const { store, basement, data, home, plan, probe = reachInternet, turnMs = TURN_MS } = this.options;
    const { messages, news, session, done, wasStopped } = this.talk.kept;
    const { model, effort } = this.acting.records.settings();
    const answered = news.findLast(({ wakes }) => wakes)?.order.answeredBy;
    const running: Running = {
      id: crypto.randomUUID(), messages, news: news.map(({ order }) => order.id), abort: new AbortController(), over: false, tookTooLong: false,
      via: messages.length ? messages.at(-1)!.via : answered === "discord" || answered === "basement" ? answered : null,
    };
    const turn: Turn = {
      id: running.id, basement, home, probe, ownerStarted: messages.length > 0, signal: running.abort.signal,
      show: (doing) => this.running === running && !running.over && this.act(doing),
      did: (what) => !running.over && this.talk.change({ done: [...this.talk.kept.done, what] }),
      follow: (id) => this.talk.change({ following: [...this.talk.kept.following, id] }),
    };
    const tool = kitFor(turn);
    // He works in no folder, but his sessions are kept by the folder he started in.
    const cwd = join(data, "basement", "tech");
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    const left = this.acting.records.settings().dailyBudgetUsd - plan!.spentToday(BASEMENT);
    const waiting = new Set(messages.map(({ id }) => id));
    this.running = running;
    this.think(messages.length ? "Thinking about what you asked" : "Looking at how it went");
    let hangUp: () => void = () => {};
    const late = setTimeout(() => {
      running.tookTooLong = true;
      running.abort.abort();
    }, turnMs);
    try {
      hangUp = plan!.start(
        {
          id: running.id, companyId: BASEMENT, agentId: TECH, job: messages.length ? "chat" : "order",
          limits: { ...TECH_LIMITS, maxUsd: Math.min(TECH_LIMITS.maxUsd, Math.max(left, 0.25)) },
          request: {
            role: TECH, model, effort, systemPrompt: TECH_SYSTEM_PROMPT, cwd, resumeSessionId: session,
            prompt: turnPrompt({ home, messages, news, done, wasStopped, discord: this.options.basement.hasDiscord(), earlier: session ? [] : this.talk.said().filter(({ id }) => !waiting.has(id)).slice(-RECAP) }),
            tools: [...lookingTools(tool, turn), ...actingTools(tool, turn), ...notingTools(tool, turn)],
            onSession: (id) => !running.over && this.talk.change({ session: id }),
            onActivity: (state) => state === "thinking" && this.running === running && !running.over && this.calm(),
          },
        },
        (result) => !running.over && this.finish(running, result),
        () => {
          clearTimeout(late);
          this.running = null;
          this.poke();
        },
      );
    } catch (error) {
      clearTimeout(late);
      this.running = null;
      throw error;
    }
    running.abort.signal.addEventListener("abort", hangUp);
  }

  /** Lets go of the turn at once; the agent itself may take a moment. Returns whether there was one. */
  private end(): boolean {
    const { running } = this;
    if (!running || running.over) return false;
    running.over = true;
    this.settle(running, { wasStopped: true });
    running.abort.abort();
    this.acting.dropAutomatic(running.id);
    this.rest();
    return true;
  }

  /** What this turn was about is dealt with. */
  private settle({ messages, news }: Running, more: Parameters<Talk["change"]>[0] = {}) {
    const { kept } = this.talk;
    this.talk.change({
      messages: kept.messages.filter(({ id }) => !messages.some((one) => one.id === id)),
      news: kept.news.filter(({ order }) => !news.includes(order.id)),
      failures: 0, notBefore: 0, done: [], held: null, wasStopped: false, ...more,
    });
  }

  /** Called in the transaction that stores how the turn went. */
  private finish(running: Running, result: RunResult) {
    const { outcome, finalText, sessionId } = result;
    const { failures, session } = this.talk.kept;
    // The limit is known by now, and the same is asked again when it has reset.
    if (outcome === "rate_limited") return;
    const text = finalText?.trim();
    if (outcome === "completed" && text) {
      this.settle(running);
      this.answer(text.length > MAX_REPLY ? `${text.slice(0, MAX_REPLY)}…` : text, running.via);
      return;
    }
    // His session is gone, which has nothing to do with the question.
    if (outcome === "error" && session !== null && sessionId === null) return this.talk.change({ session: null });
    const broke = outcome === "error" || outcome === "aborted";
    if (failures < 1) {
      // The session may be what is broken, so then the next try starts a new one.
      return this.talk.change({ failures: 1, notBefore: broke ? Date.now() + this.options.plan!.retryDelayMs : 0, ...(broke && { session: null }) });
    }
    const why = running.tookTooLong ? "It took too long." : ({ completed: "The turn ended twice without an answer.", max_turns: "It took more steps than allowed.", budget: "It reached the cost limit for one answer.", aborted: "The agent stopped responding." }[outcome as string] ?? (result.error ?? "Something went wrong.").slice(0, 1000));
    const { done } = this.talk.kept;
    this.settle(running, broke ? { session: null } : {});
    this.answer(`${running.messages.length ? "I couldn't answer that." : "I couldn't look at how the work order went."} ${why}${running.messages.length ? " Write again to have another try." : ""}${done.length ? `\n\nThis was done before that:\n\n${done.map((line) => `- ${line}`).join("\n")}` : ""}`, running.via);
  }

  private answer(text: string, via: Said["via"]) {
    this.put({ id: newId("s"), at: Date.now(), from: "tech", text, via });
  }

  /** Stores a line of the conversation, tells everybody, and prints it. */
  private put(said: Said) {
    const { records } = this.acting;
    this.options.store.tx(() => {
      this.talk.add(said);
      records.emit({ type: "basement.said", said });
      records.happened({ who: said.from, via: said.via, kind: "said", text: said.text, result: null });
    });
  }

  // ---- What the room shows

  private act(doing: string) {
    if (this.calming) clearTimeout(this.calming);
    this.calming = null;
    this.actingSince = Date.now();
    this.set("acting", doing);
  }
  private think(doing = "Thinking") {
    this.set("thinking", doing);
  }
  /** Back to thinking, but not before anybody could see what he did. */
  private calm() {
    if (this.now.state !== "acting" || this.calming) return;
    this.calming = setTimeout(() => {
      this.calming = null;
      if (this.running && !this.running.over && this.now.state === "acting") this.think();
    }, Math.max(0, this.actingSince + SEEN_MS - Date.now()));
  }
  private rest(doing = IDLE) {
    if (this.calming) clearTimeout(this.calming);
    this.calming = null;
    // First that he's done, for whoever waited for an answer, and then where he goes.
    if (this.now.state !== "waiting") this.set("idle", doing);
    if (doing === IDLE && this.acting.waiting().length) this.set("waiting", "Waiting for you at the help desk");
    else this.set("idle", doing);
  }

  private set(state: TechState, doing: string) {
    this.now = { state, doing };
    this.show();
  }

  /** Tells the website, when there is something new. */
  private show() {
    const tech = this.shown();
    const told = JSON.stringify(tech);
    if (told === this.told) return;
    this.told = told;
    this.acting.records.emit({ type: "basement.tech", tech });
  }
}

/** Apple's own test page, which every Mac asks for anyway. */
async function reachInternet(): Promise<string> {
  try {
    const response = await fetch("http://captive.apple.com/hotspot-detect.html", { signal: AbortSignal.timeout(5000), redirect: "manual" });
    return (await response.text()).includes("Success") ? "the internet can be reached" : "a sign-in page is in the way";
  } catch {
    return "the internet can't be reached";
  }
}
