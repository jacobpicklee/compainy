// The companies on Discord: a category for each, with a channel where its Project Manager answers,
// and a thread for each card that needs the owner. Discord only passes things on. What happened
// comes from the event log, so what was missed while the line was down is told later, and
// what the owner wrote meanwhile is asked for.
import type { Agent, Card, Company, CompanyEvent, Message, Picture } from "../../shared/types.ts";
import { isChristmas } from "../../shared/theme.ts";
import { type Engine, WORK_IS_FINISHED } from "../engine/index.ts";
import { messageOf } from "../errors.ts";
import { pictureFile } from "../pictures.ts";
import { compareIds, refusal, type Discord, type Hook, type Interaction, type Post, type Said } from "./api.ts";
import { faceOf } from "./face.ts";
import { MAX_MESSAGE, pieces } from "./text.ts";

/** What a company's channels are in. */
interface Category {
  id: string;
  name: string;
}

/** The channel of a company's PM. */
interface Office {
  channel: string;
  /** Where it was put. Missing in those from when all companies shared one category. */
  category?: string;
  topic: string;
  /** One for each person who has spoken, so that everybody has their own name and face. `look` tells when they have changed. */
  hooks: Record<string, Hook & { look: string }>;
  /** The last event that has been told. */
  seq: number;
  /** The day on which the owner last heard that the budget is used up. */
  budgetDay?: string;
}

/** A card's thread. */
interface Thread {
  id: string;
  channel: string;
  /** What it last said the card needs, or null when that was dealt with. */
  shown: string | null;
  buttons: { agentId: string; message: string } | null;
  closed: boolean;
  /** It has said that the card was merged, and is going live. */
  merged?: boolean;
}

/** The category that all companies once shared, until a company takes it over. */
const SHARED_CATEGORY = "discord:category";
const categoryKey = (companyId: string) => `discord:category:${companyId}`;
const officeKey = (companyId: string) => `discord:office:${companyId}`;
const threadKey = (cardId: string) => `discord:thread:${cardId}`;
/** Which card a thread is about. */
const placeKey = (thread: string) => `discord:place:${thread}`;
/** The last message that was read in a channel or thread. */
const seenKey = (channel: string) => `discord:seen:${channel}`;
/** Messages to the PM that came from Discord and have no answer yet, with where they were written. */
const WAITING = "discord:waiting:";

const PICTURES_ELSEWHERE = "-# The pictures are on the website.";

const RETRY_MS = 30_000;
/** Discord shows that somebody is typing for ten seconds. */
const TYPING_MS = 8000;
const MAX_ATTACHMENT = 200_000;
/** The most that Discord takes in one message. */
const MAX_PICTURES = 10;

const plain = (title: string) => title.replace(/[\\*_~`|<>]/g, "\\$&");
const nameOfCard = (card: Card) => `card ${card.number}, **${plain(card.title)}**`;

export interface BotOptions {
  engine: Engine;
  discord: Discord;
  retryMs?: number;
}

export class Bot {
  private engine: Engine;
  private discord: Discord;
  private retryMs: number;
  private owner = "";
  private stopped = false;
  /** One thing at a time, in the order it came. */
  private queue: Promise<void> = Promise.resolve();
  private woken = false;
  private retry: ReturnType<typeof setTimeout> | undefined;
  private typing: ReturnType<typeof setInterval>;
  private unsubscribe: () => void;

  constructor({ engine, discord, retryMs = RETRY_MS }: BotOptions) {
    this.engine = engine;
    this.discord = discord;
    this.retryMs = retryMs;
    this.unsubscribe = engine.store.onCommit((events) => {
      if (events.some(({ body }) => body.type !== "agent.activity" && body.type !== "turn.updated")) this.wake();
    });
    this.typing = setInterval(() => this.showTyping(), TYPING_MS);
  }

  /** The line is open, for the first time or again. */
  ready() {
    this.do(async () => {
      this.owner = await this.discord.owner();
      await this.forgetWhatIsGone();
      await this.sync();
      await this.catchUp();
    });
  }

  async stop() {
    this.stopped = true;
    this.unsubscribe();
    clearInterval(this.typing);
    clearTimeout(this.retry);
    await Promise.race([this.queue, Bun.sleep(3000)]);
  }

  /** Resolves when everything that was begun is done. For the tests. */
  async idle() {
    for (let last; last !== this.queue; ) await (last = this.queue);
  }

  // ---- What the owner does

  /** Something was written on the server. */
  said(said: Said) {
    this.do(() => this.hear(said));
  }

  /** A button was pressed. */
  async pressed(interaction: Interaction, by: string, message: string, button: string) {
    await this.act(interaction, by, button, async (card, what) => {
      const thread = this.store.get<Thread>(threadKey(card.id));
      // Without the second check, a button could answer a question that isn't on Discord yet.
      if (thread?.buttons?.message !== message || thread.shown !== needKey(card)) throw new Error("This has been dealt with already.");
      const question = openQuestion(this.engine, card);
      if (what === "approve") await this.engine.approve(card.id);
      else if (what === "looks-good" && question) this.engine.sendMessage(card.id, { to: question.from, body: "Looks good.", replyTo: question.id });
      else this.engine.retry(card.id);
    });
  }

  /** The window that asks for changes was sent. */
  async submitted(interaction: Interaction, by: string, window: string, text: string) {
    await this.act(interaction, by, window, async (card) => {
      this.engine.requestChanges(card.id, text.trim());
      const thread = this.store.get<Thread>(threadKey(card.id));
      // What is typed in a window isn't seen in the thread by itself.
      if (thread) for (const piece of pieces(text.trim().replace(/^/gm, "> "), MAX_MESSAGE - 100)) await this.discord.say(thread.id, `You asked for changes:\n${piece}`);
    });
  }

  private async act(interaction: Interaction, by: string, id: string, work: (card: Card, what: string) => Promise<void>) {
    try {
      const [what = "", cardId = ""] = id.split(":");
      const card = this.store.card(cardId);
      // The window has to be the first answer, and Discord waits only three seconds for it.
      if (what === "changes" && card?.column === "approval" && by === this.owner) {
        return await this.discord.ask(interaction, `send-changes:${cardId}`, `Changes to card ${card.number}`, "What should change?");
      }
      await this.discord.acknowledge(interaction);
      try {
        if (by !== this.owner) throw new Error("Only the owner of this server can do that.");
        if (!card) throw new Error("That card doesn't exist any more.");
        if (what === "changes") throw new Error("This has been dealt with already.");
        await work(card, what);
      } catch (error) {
        await this.discord.whisper(interaction, messageOf(error).slice(0, MAX_MESSAGE));
      }
    } catch (error) {
      this.warn("couldn't answer a button", error);
    }
  }

  private async hear(said: Said) {
    const { store, engine } = this;
    if (said.author !== this.owner) return;
    const seen = store.get<string>(seenKey(said.channel));
    if (seen && compareIds(said.id, seen) <= 0) return;
    const cardId = store.get<string>(placeKey(said.channel));
    const company = cardId ? engine.company(engine.card(cardId).companyId) : store.companies().find(({ id }) => this.officeOf(id)?.channel === said.channel);
    if (!company) return;

    const { text, unread } = await this.read(said);
    let problem = unread.length ? `I can only pass on text, so ${unread.join(", ")} didn't get through.` : null;
    let answered = false;
    store.tx(() => {
      store.set(seenKey(said.channel), said.id);
      if (!text) return;
      try {
        const question = cardId ? openQuestion(engine, engine.card(cardId)) : null;
        if (question) {
          engine.sendMessage(cardId!, { to: question.from, body: text, replyTo: question.id });
          answered = true;
          return;
        }
        const message = cardId ? engine.sendMessage(cardId, { to: engine.byRole(company.id, "pm").id, body: text }) : engine.tell(company.id, text);
        store.set(`${WAITING}${message.id}`, said.channel);
      } catch (error) {
        problem = messageOf(error);
      }
    });
    if (problem) await this.discord.say(said.channel, problem);
    if (answered) await this.discord.react(said.channel, said.id, "✅");
    else if (text) {
      const why = engine.silence(company.id);
      if (why) await this.discord.say(said.channel, `${why} ${engine.byRole(company.id, "pm").name} will answer once work goes on.`);
      else this.showTyping();
    }
  }

  /** The text of a message. Discord makes a file of what is too long for one. */
  private async read({ text, attachments }: Said): Promise<{ text: string; unread: string[] }> {
    const parts = [text.trim()];
    const unread: string[] = [];
    for (const { name, url, size, isText } of attachments) {
      const content = isText && size <= MAX_ATTACHMENT ? await fetch(url, { signal: AbortSignal.timeout(15_000) }).then((file) => (file.ok ? file.text() : null)).catch(() => null) : null;
      if (content === null) unread.push(`"${name}"`);
      else parts.push(content.trim());
    }
    return { text: parts.filter(Boolean).join("\n\n").slice(0, 100_000), unread };
  }

  /** Reads what was written while nobody listened. */
  private async catchUp() {
    const { store } = this;
    const threads = (await this.discord.threads()).filter((id) => store.get(placeKey(id)));
    const channels = store.companies().flatMap(({ id }) => this.officeOf(id)?.channel ?? []);
    for (const channel of [...channels, ...threads]) {
      for (;;) {
        const messages = await this.discord.messagesAfter(channel, store.get<string>(seenKey(channel)) ?? channel);
        for (const message of messages) await this.hear(message);
        const last = messages.at(-1);
        if (last) store.set(seenKey(channel), last.id);
        if (messages.length < 100) break;
      }
    }
  }

  private showTyping() {
    if (this.stopped) return;
    const { store } = this;
    const channels = new Set<string>();
    for (const id of store.keys(WAITING)) {
      const message = store.message(id);
      if (message && this.engine.silence(message.companyId) === null) channels.add(store.get<string>(`${WAITING}${id}`)!);
    }
    // Nice to have, so nothing depends on it.
    for (const channel of channels) this.discord.typing(channel).catch(() => {});
  }

  // ---- What the owner hears

  private wake() {
    if (this.woken || this.stopped || !this.owner) return;
    this.woken = true;
    this.do(() => {
      this.woken = false;
      return this.sync();
    });
  }

  private async sync() {
    clearTimeout(this.retry);
    for (const company of this.store.companies()) {
      await this.openOffice(company);
      for (;;) {
        const events = this.store.events(company.id, this.officeOf(company.id)!.seq, 500);
        for (const event of events) {
          if (event.body.type !== "message.updated" && event.body.type !== "card.updated") continue;
          await this.tell(company, event);
          this.change(company.id, { seq: event.seq });
        }
        if (!events.length) break;
        this.change(company.id, { seq: events.at(-1)!.seq });
      }
    }
  }

  private async tell(company: Company, { body }: CompanyEvent) {
    const tellOnce = async () => {
      if (body.type === "message.updated") await this.passOn(company, body.message);
      if (body.type === "card.updated") await this.showCard(company, body.card.id);
    };
    try {
      try {
        await tellOnce();
      } catch (error) {
        if (!refusal(error)?.gone) throw error;
        // The owner removed the thread or the channel, so it goes to a new one.
        if (body.type === "card.updated") this.store.set(threadKey(body.card.id), null);
        await this.forgetWhatIsGone();
        await this.openOffice(company);
        await tellOnce();
      }
    } catch (error) {
      // Without a connection it's told later. What Discord refuses would be refused again.
      if (!refusal(error)) throw error;
      this.warn("a message was refused", error);
    }
  }

  /** The category of a company, made when it has none. */
  private async openCategory(company: Company): Promise<string> {
    const { store } = this;
    const key = categoryKey(company.id);
    const name = company.name.slice(0, 100);
    let category = store.get<Category>(key);
    if (!category) {
      const shared = store.get<string>(SHARED_CATEGORY);
      category = shared ? { id: shared, name: "compAIny" } : { id: await this.discord.createCategory(name), name };
      store.tx(() => {
        store.set(key, category);
        store.set(SHARED_CATEGORY, null);
      });
    }
    if (category.name !== name) {
      await this.discord.renameCategory(category.id, name).catch((error) => this.leaveIt("couldn't rename a category", error));
      store.set(key, { ...category, name });
    }
    return category.id;
  }

  /** The channel of a company's PM, made when it has none. */
  private async openOffice(company: Company) {
    const { store } = this;
    const pm = this.engine.byRole(company.id, "pm");
    const category = await this.openCategory(company);
    const topic = `Talk to ${pm.name}, the Project Manager of ${company.name}.`.slice(0, 1000);
    const office = this.officeOf(company.id);
    if (office) {
      if (office.category === category && office.topic === topic) return;
      await this.discord.updateChannel(office.channel, category, "pm", topic).catch((error) => this.leaveIt("couldn't change a channel", error));
      this.change(company.id, { category, topic });
      return;
    }
    const channel = await this.discord.createChannel(category, "pm", topic);
    store.tx(() => {
      store.set(officeKey(company.id), { channel, category, topic, hooks: {}, seq: store.lastSeq() } satisfies Office);
      store.set(seenKey(channel), channel);
    });
    await this.postAs(company, pm, {
      content: `Hi! I'm ${pm.name}, the Project Manager of ${plain(company.name)}. Tell me what you'd like built, or ask me how things are going. When a card needs you, I'll open a thread for it here.`,
    });
    for (const card of store.cards(company.id)) if (card.needsYou) await this.showCard(company, card.id);
  }

  /** An answer to something that was written on Discord goes back there. */
  private async passOn(company: Company, message: Message) {
    const { store } = this;
    if (message.to !== "user" || message.kind !== "answer" || !message.replyTo) return;
    const asked = store.message(message.replyTo);
    if (!asked) return;
    // One answer may be for several messages.
    const waiting = store.keys(WAITING).filter((id) => {
      const other = store.message(id);
      return other && other.companyId === asked.companyId && other.cardId === asked.cardId && other.createdAt <= asked.createdAt;
    });
    if (!waiting.length) return;
    const channel = store.get<string>(`${WAITING}${waiting[0]}`)!;
    const done = () => store.tx(() => waiting.forEach((id) => store.set(`${WAITING}${id}`, null)));
    try {
      const agent = store.agent(message.from);
      const thread = channel === this.officeOf(company.id)!.channel ? undefined : channel;
      for (const content of pieces(message.body)) {
        if (agent) await this.postAs(company, agent, { content, thread });
        else await this.discord.say(channel, content);
      }
    } catch (error) {
      if (refusal(error)) done();
      throw error;
    }
    done();
  }

  /** Makes the thread of a card say what the card needs now. */
  private async showCard(company: Company, cardId: string) {
    const { store } = this;
    const card = this.engine.card(cardId);
    const pm = this.engine.byRole(company.id, "pm");
    const isOver = card.column === "done" || card.column === "cancelled";
    const need = isOver ? null : card.needsYou;
    if (need?.reason === "stuck" && !need.messageId) return this.tellBudget(company, pm, need.text);

    let thread = this.threadOf(company, cardId);
    const key = need && needKey(card);
    const change = (patch: Partial<Thread>) => store.set(threadKey(cardId), (thread = { ...thread!, ...patch }));

    if (thread && thread.shown !== key && thread.buttons) {
      const hook = this.officeOf(company.id)!.hooks[thread.buttons.agentId];
      if (hook) await this.discord.removeButtons(hook, thread.buttons.message, thread.id).catch((error) => this.warn("couldn't remove old buttons", error));
      change({ buttons: null });
    }
    if (need && thread?.shown !== key) {
      const question = openQuestion(this.engine, card);
      const from = (question && store.agent(question.from)) ?? pm;
      const isNew = !thread;
      if (!thread) {
        const line = {
          question: `I have a question about ${nameOfCard(card)}.`,
          stuck: `We're stuck on ${nameOfCard(card)}, and need your word.`,
          failed: `Something went wrong on ${nameOfCard(card)}.`,
          approval: `${nameOfCard(card).replace("c", "C")}, is finished and waits for your approval.`,
        }[need.reason];
        const message = await this.postAs(company, from, { content: line });
        const { channel } = this.officeOf(company.id)!;
        const id = await this.discord.startThread(channel, message, `${card.number} · ${card.title}`);
        store.tx(() => {
          thread = { id, channel, shown: null, buttons: null, closed: false };
          store.set(threadKey(cardId), thread);
          store.set(placeKey(id), cardId);
          store.set(seenKey(id), id);
        });
      }
      const isMockup = !!question?.pictures?.length;
      const text = question
        ? `${question.body}\n\n-# ${isMockup ? "Press the button if you like it, or write here what should change." : "Answer here in the thread."}`
        : need.reason === "approval"
          ? [card.report, need.text === WORK_IS_FINISHED && card.report ? null : need.text].filter(Boolean).join("\n\n")
          : need.text;
      const buttons: Post["buttons"] = question
        ? isMockup
          ? [{ id: `looks-good:${card.id}`, label: "Looks good", look: "good" }]
          : undefined
        : need.reason === "approval"
          ? [{ id: `approve:${card.id}`, label: company.settings.deployCommand ? "Approve and deploy" : "Approve", look: "good" }, { id: `changes:${card.id}`, label: "Request changes", look: "plain" }]
          : [{ id: `retry:${card.id}`, label: "Try again", look: "plain" }];
      const pictures = await this.load(question ? question.pictures : need.reason === "approval" ? store.tasks(cardId).flatMap((task) => task.pictures ?? []) : []);
      const parts: Pick<Post, "content" | "pictures">[] = pieces(text, MAX_MESSAGE - 100).map((content) => ({ content }));
      // The last part has the buttons, so nothing may come after it.
      while (pictures.length > MAX_PICTURES) parts.splice(-1, 0, { content: "", pictures: pictures.splice(0, MAX_PICTURES) });
      parts.at(-1)!.pictures = pictures;
      for (const [i, part] of parts.entries()) {
        const isLast = i === parts.length - 1;
        // Somebody who hasn't written in a thread isn't told about it, so later news calls them by name.
        const mention = isLast && !isNew ? this.owner : undefined;
        const message = await this.postAs(company, from, { ...part, content: mention ? `${part.content}\n\n<@${mention}>` : part.content, thread: thread!.id, mention, buttons: isLast ? buttons : undefined });
        if (isLast) change({ shown: key, closed: false, buttons: buttons ? { agentId: from.id, message } : null });
      }
      return;
    }
    if (thread && !need && thread.shown) change({ shown: null });
    if (thread && card.column === "deploying" && !thread.merged) {
      change({ merged: true });
      await this.postAs(company, pm, { content: `Merged into ${plain(company.defaultBranch)}. It's going live now.`, thread: thread.id });
    }
    if (!isOver || thread?.closed) return;

    const merged = `${nameOfCard(card).replace("c", "C")}, is finished and merged into ${plain(company.defaultBranch)}.`;
    if (thread) {
      change({ closed: true });
      await this.postAs(company, pm, { content: card.column === "cancelled" ? "This card was cancelled." : card.deployed ? "It's live." : `Merged into ${plain(company.defaultBranch)}.`, thread: thread.id });
      await this.discord.archive(thread.id);
    } else if (card.column === "done" && this.store.get(`discord:told:${cardId}`) === null) {
      // It was merged by itself, so this is the first the owner hears of it.
      store.set(`discord:told:${cardId}`, true);
      for (const content of pieces([merged, card.report].filter(Boolean).join("\n\n"))) await this.postAs(company, pm, { content });
    }
  }

  /** It holds back the whole company, so it's for the channel, and once a day is enough. */
  private async tellBudget(company: Company, pm: Agent, text: string) {
    const today = new Date().toDateString();
    if (this.officeOf(company.id)!.budgetDay === today) return;
    await this.postAs(company, pm, { content: text });
    this.change(company.id, { budgetDay: today });
  }

  /** Posts in a company's channel, or a thread in it, with somebody's own name and face. */
  private async postAs(company: Company, agent: Agent, post: Post): Promise<string> {
    const hook = await this.hookOf(company, agent);
    try {
      return await this.send(hook, post);
    } catch (error) {
      // 10015: somebody removed it on Discord.
      if (refusal(error)?.code !== 10015) throw error;
      const { [agent.id]: _, ...hooks } = this.officeOf(company.id)!.hooks;
      this.change(company.id, { hooks });
      return this.send(await this.hookOf(company, agent), post);
    }
  }

  /** The text goes out even if its pictures can't. */
  private async send(hook: Hook, post: Post): Promise<string> {
    try {
      return await this.discord.post(hook, post);
    } catch (error) {
      if (!post.pictures?.length || refusal(error)?.gone) throw error;
      const message = await this.discord.post(hook, { ...post, pictures: [], content: `${post.content}\n${PICTURES_ELSEWHERE}` });
      this.warn("couldn't send pictures", error);
      return message;
    }
  }

  private async load(pictures: Picture[] = []): Promise<NonNullable<Post["pictures"]>> {
    const loaded = await Promise.all(
      pictures.map(async ({ id, caption }) => {
        const bytes = await pictureFile(this.engine.home, id)?.bytes().catch((error) => this.warn("couldn't read a picture", error));
        return bytes ? [{ bytes, caption }] : [];
      }),
    );
    return loaded.flat();
  }

  private async hookOf(company: Company, agent: Agent): Promise<Hook> {
    const face = faceOf(agent, company, isChristmas(this.engine.settings().christmas ?? "auto", new Date()));
    const look = `${agent.name} ${Bun.hash(face)}`;
    const { channel, hooks } = this.officeOf(company.id)!;
    const known = hooks[agent.id];
    if (known?.look === look) return known;
    const hook = known ?? (await this.discord.createHook(channel, agent.name, face));
    // Looking a little out of date is better than saying nothing.
    if (known) await this.discord.updateHook(known, agent.name, face).catch((error) => this.warn("couldn't change a face", error));
    const next = { id: hook.id, token: hook.token, look };
    this.change(company.id, { hooks: { ...hooks, [agent.id]: next } });
    return next;
  }

  // ---- What is where

  private get store() {
    return this.engine.store;
  }
  private officeOf(companyId: string): Office | null {
    return this.store.get<Office>(officeKey(companyId));
  }
  private change(companyId: string, patch: Partial<Office>) {
    this.store.set(officeKey(companyId), { ...this.officeOf(companyId)!, ...patch });
  }
  private threadOf(company: Company, cardId: string): Thread | null {
    const thread = this.store.get<Thread>(threadKey(cardId));
    // One in a channel that was removed is gone too.
    return thread?.channel === this.officeOf(company.id)!.channel ? thread : null;
  }

  /** Channels the owner removed are made again, and it's the same when the bot moves to another server. */
  private async forgetWhatIsGone() {
    const { store } = this;
    const there = new Set(await this.discord.channels());
    const shared = store.get<string>(SHARED_CATEGORY);
    if (shared && !there.has(shared)) store.set(SHARED_CATEGORY, null);
    for (const { id } of store.companies()) {
      const category = store.get<Category>(categoryKey(id));
      if (category && !there.has(category.id)) store.set(categoryKey(id), null);
      const office = this.officeOf(id);
      if (office && !there.has(office.channel)) store.set(officeKey(id), null);
    }
  }

  private do(work: () => Promise<void>) {
    this.queue = this.queue.then(async () => {
      if (this.stopped) return;
      try {
        await work();
      } catch (error) {
        if (this.stopped) return;
        this.warn("something didn't work, trying again shortly", error);
        clearTimeout(this.retry);
        // Asks for everything that may have been missed, including what this was about.
        this.retry = setTimeout(() => this.ready(), this.retryMs);
      }
    });
  }

  /** What Discord refuses isn't tried again. Without a connection, or when the thing is gone, it is. */
  private leaveIt(what: string, error: unknown) {
    if (refusal(error)?.gone !== false) throw error;
    this.warn(what, error);
  }

  private warn(what: string, error: unknown) {
    if (!this.stopped) console.warn(`Discord: ${what}: ${messageOf(error)}`);
  }
}

/** Tells apart what a card has needed over time. Null when it needs nothing. */
function needKey({ needsYou, report }: Card): string | null {
  return needsYou && `${needsYou.reason}:${needsYou.messageId ?? Bun.hash(`${needsYou.text}${report}`)}`;
}

function openQuestion({ store }: Engine, { needsYou }: Card): Message | null {
  return needsYou?.messageId ? store.message(needsYou.messageId) : null;
}
