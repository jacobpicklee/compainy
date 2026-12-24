// The companies on Discord: a category for each, with a channel for everybody who has something to
// say to the owner, and a thread for each card that needs them, in the channel of whoever asks.
// Discord only passes things on. What happened comes from the event log, so what was missed while
// the line was down is told later, and what the owner wrote meanwhile is asked for.
import type { Agent, Card, Company, CompanyEvent, Idea, Message, Picture, Role } from "../../shared/types.ts";
import { isChristmas } from "../../shared/theme.ts";
import { type Engine, WORK_IS_FINISHED } from "../engine/index.ts";
import { ROLE_NAMES } from "../engine/prompts.ts";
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

/** The channel of somebody on the team. */
interface Room {
  channel: string;
  /** Where it was put. Missing in those from when all companies shared one category. */
  category?: string;
  topic: string;
  /** What was open when it was made hasn't been shown yet. */
  isNew?: boolean;
  /** What gives them their name and face, by agent. In a PM's there may be others, from when the team posted there too. `look` tells when it has changed. */
  hooks: Record<string, Hook & { look: string }>;
}

/** The PM's. */
interface Office extends Room {
  /** The last event that has been told. */
  seq: number;
  /** What the owner heard that day about why the whole company waits. */
  told?: { day: string; texts: string[] };
}

/** A card's thread in somebody's channel. There is at most one in each. */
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

/** An idea's post in the channel of whoever had it. The Coach's older ones are in the PM's. */
interface IdeaPost {
  channel: string;
  message: string;
  /** What it says became of the idea, or null while it has its buttons. */
  said: string | null;
}

/** The category that all companies once shared, until a company takes it over. */
const SHARED_CATEGORY = "discord:category";
const categoryKey = (companyId: string) => `discord:category:${companyId}`;
const officeKey = (companyId: string) => `discord:office:${companyId}`;
const roomKey = ({ companyId, role }: Agent) =>
  role === "pm" ? officeKey(companyId) : role === "muse" ? `discord:muse:${companyId}` : `discord:room:${companyId}:${role}`;
const ideaKey = (ideaId: string) => `discord:idea:${ideaId}`;
const threadKey = ({ role }: Agent, cardId: string) => `discord:thread:${cardId}${role === "pm" ? "" : `:${role}`}`;
/** Which card a thread is about. */
const placeKey = (thread: string) => `discord:place:${thread}`;
/** The last message that was read in a channel or thread. */
const seenKey = (channel: string) => `discord:seen:${channel}`;
/** Messages to the PM or Muse that came from Discord and have no answer yet, with where they were written. */
const WAITING = "discord:waiting:";

/** Where a channel isn't called like the role. */
const CHANNEL_NAMES: Partial<Record<Role, string>> = { senior_dev: "developer", uiux: "design", infosec: "security" };
/** Who has a channel from the start, and what it's for. The others get one with their first question. */
const HELLOS: Partial<Record<Role, string>> = {
  pm: "Tell me what you'd like built, or ask me how things are going. When a card needs you, I'll open a thread for it here.",
  uiux: "When I have a mock-up or a question for you, I'll open a thread for it here.",
  muse: "Once a day I'll show you ideas for what it could have next. Make one a card, pass on it, or talk about it with me here.",
  coach: "Once a week I'll tell you how the work went, and I may suggest a change. Make it a card, or pass on it.",
};
/** The others only take answers to what they have asked. */
const canChat = ({ role }: Agent) => role === "pm" || role === "muse";

const PICTURES_ELSEWHERE = "-# The pictures are on the website.";

const DEALT_WITH = "This has been dealt with already.";

const RETRY_MS = 30_000;
/** Discord shows that somebody is typing for ten seconds. */
const TYPING_MS = 8000;
const MAX_ATTACHMENT = 200_000;
/** The most that Discord takes in one message. */
const MAX_PICTURES = 10;

const plain = (text: string) => text.replace(/[\\*_~`|<>]/g, "\\$&");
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
    await this.act(interaction, by, button, async (what, id) => {
      const idea = this.store.idea(id);
      if (idea) {
        // One that was passed on could still become a card, but not with an old button.
        if (what !== "make-card" || idea.status !== "open") throw new Error(DEALT_WITH);
        return void this.engine.makeCard(id);
      }
      const card = this.engine.card(id);
      if (what === "changes") throw new Error(DEALT_WITH);
      const shown = this.threadsOf(card).find(({ thread }) => thread.buttons?.message === message)?.thread.shown;
      // Without the second check, a button could answer a question that isn't on Discord yet.
      if (!shown || shown !== needKey(card)) throw new Error(DEALT_WITH);
      const question = openQuestion(this.engine, card);
      if (what === "approve") await this.engine.approve(card.id);
      else if (what === "looks-good" && question) this.engine.sendMessage(card.id, { to: question.from, body: "Looks good.", replyTo: question.id });
      else this.engine.retry(card.id);
    });
  }

  /** A window that asks for a text was sent. */
  async submitted(interaction: Interaction, by: string, window: string, text: string) {
    await this.act(interaction, by, window, async (what, id) => {
      if (what === "send-pass") return void this.engine.passOnIdea(id, text.trim());
      this.engine.requestChanges(id, text.trim());
      const thread = this.threadOf(this.engine.byRole(this.engine.card(id).companyId, "pm"), id);
      // What is typed in a window isn't seen in the thread by itself.
      if (thread) for (const piece of pieces(text.trim().replace(/^/gm, "> "), MAX_MESSAGE - 100)) await this.discord.say(thread.id, `You asked for changes:\n${piece}`);
    });
  }

  private async act(interaction: Interaction, by: string, pressed: string, work: (what: string, id: string) => Promise<void>) {
    try {
      const [what = "", id = ""] = pressed.split(":");
      if (by === this.owner) {
        // A window has to be the first answer, and Discord waits only three seconds for it.
        const card = what === "changes" && this.store.card(id);
        if (card && card.column === "approval") return await this.discord.ask(interaction, `send-changes:${id}`, `Changes to card ${card.number}`, "What should change?", true);
        const idea = what === "pass" && this.store.idea(id);
        if (idea && idea.status === "open") return await this.discord.ask(interaction, `send-pass:${id}`, `Pass on idea ${idea.number}`, "Why not? It helps me come up with better ones", false);
      }
      await this.discord.acknowledge(interaction);
      try {
        if (by !== this.owner) throw new Error("Only the owner of this server can do that.");
        await work(what, id);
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
    const place = cardId ? this.threadsOf(engine.card(cardId)).find(({ thread }) => thread.id === said.channel) : null;
    const to = cardId
      ? (place?.agent ?? engine.byRole(engine.card(cardId).companyId, "pm"))
      : store.companies().flatMap(({ id }) => store.agents(id)).find((agent) => this.roomOf(agent)?.channel === said.channel);
    if (!to) return;

    const { text, unread } = await this.read(said);
    let problem = unread.length ? `I can only pass on text, so ${unread.join(", ")} didn't get through.` : null;
    let answered = false;
    let asked = false;
    store.tx(() => {
      store.set(seenKey(said.channel), said.id);
      if (!text) return;
      try {
        const card = cardId ? engine.card(cardId) : null;
        const question = card && place?.thread.shown === needKey(card) ? openQuestion(engine, card) : null;
        if (question) {
          engine.sendMessage(cardId!, { to: question.from, body: text, replyTo: question.id });
          answered = true;
          return;
        }
        if (!canChat(to)) {
          problem = `${to.name} ${cardId ? "isn't waiting for an answer here" : "only reads answers in the threads of cards"}. ${this.whereToTalk(to.companyId)}`;
          return;
        }
        const message = cardId ? engine.sendMessage(cardId, { to: to.id, body: text }) : engine.tell(to.companyId, text, to.id);
        store.set(`${WAITING}${message.id}`, said.channel);
        asked = true;
      } catch (error) {
        problem = messageOf(error);
      }
    });
    if (problem) await this.discord.say(said.channel, problem);
    if (answered) await this.discord.react(said.channel, said.id, "✅");
    if (asked) {
      const why = engine.silence(to.companyId);
      if (why) await this.discord.say(said.channel, `${why} ${to.name} will answer once work goes on.`);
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
    const channels = store.companies().flatMap(({ id }) => this.roomsOf(id)).map(({ channel }) => channel);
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
          if (!["message.updated", "card.updated", "idea.updated"].includes(event.body.type)) continue;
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
      if (body.type === "idea.updated") await this.showIdea(company, body.idea.id);
    };
    try {
      try {
        await tellOnce();
      } catch (error) {
        if (!refusal(error)?.gone) throw error;
        // The owner removed the thread or the channel, so it goes to a new one.
        await this.forgetWhatIsGone();
        await this.openOffice(company);
        await tellOnce();
      }
    } catch (error) {
      this.giveUp("a message was refused", error);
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

  /** The channels of a company, made when they are missing. They stay when somebody goes. */
  private async openOffice(company: Company) {
    const { store, engine } = this;
    const cards = store.cards(company.id).filter((card) => card.needsYou);
    // Somebody's channel may have been removed together with their question.
    const asking = new Set(cards.filter((card) => !this.isShown(card)).map((card) => openQuestion(engine, card)?.from));
    const team = store.agents(company.id);
    // The PM is the first of the team, and the other channels say where theirs is.
    for (const agent of team) if (this.roomOf(agent) || (HELLOS[agent.role] && !agent.away) || asking.has(agent.id)) await this.openRoom(company, agent);
    const added = team.filter((agent) => this.roomOf(agent)?.isNew);
    if (!added.length) return;
    for (const card of cards) await this.showCard(company, card.id).catch((error) => this.giveUp("a message was refused", error));
    for (const idea of store.ideas(company.id, 0)) await this.showIdea(company, idea.id).catch((error) => this.giveUp("an idea was refused", error));
    for (const agent of added) store.set(roomKey(agent), { ...this.roomOf(agent)!, isNew: undefined });
  }

  /** Makes somebody's channel if it's missing, and keeps what it says about itself up to date. */
  private async openRoom(company: Company, agent: Agent) {
    const { store } = this;
    const { role } = agent;
    const key = roomKey(agent);
    const category = await this.openCategory(company);
    const name = CHANNEL_NAMES[role] ?? role;
    const who = (of: string) => `${agent.name}, ${canChat(agent) ? `the ${ROLE_NAMES[role]} of` : `${ROLE_NAMES[role]} at`} ${of}`;
    const about = canChat(agent)
      ? `Talk to ${who(company.name)}${role === "muse" ? ", about ideas" : ""}.`
      : `From ${who(company.name)}, who only reads answers in the threads of cards. ${this.whereToTalk(company.id)}`;
    const topic = about.slice(0, 1000);
    const room = store.get<Room>(key);
    if (room) {
      if (room.category === category && room.topic === topic) return;
      await this.discord.updateChannel(room.channel, category, name, topic).catch((error) => this.leaveIt("couldn't change a channel", error));
      store.set(key, { ...room, category, topic });
      return;
    }
    const channel = await this.discord.createChannel(category, name, topic);
    store.tx(() => {
      const made: Room = { channel, category, topic, isNew: true, hooks: {} };
      store.set(key, role === "pm" ? ({ ...made, seq: store.lastSeq() } satisfies Office) : made);
      store.set(seenKey(channel), channel);
    });
    const hello = `Hi! I'm ${who(plain(company.name))}. ${HELLOS[role] ?? "When I have a question for you, I'll open a thread for it here."}`;
    await this.postAs(company, agent, { content: canChat(agent) ? hello : `${hello} I only read answers in the threads of cards. ${this.whereToTalk(company.id)}` });
  }

  /** An answer to something that was written on Discord goes back there. The Coach's weekly words are always told. */
  private async passOn(company: Company, message: Message) {
    const { store } = this;
    const coach = message.kind === "report" && message.to === "user" ? store.agent(message.from) : null;
    if (coach?.role === "coach") return void (await this.postAs(company, coach, { content: message.body }));
    if (message.to !== "user" || message.kind !== "answer" || !message.replyTo) return;
    const asked = store.message(message.replyTo);
    if (!asked) return;
    // One answer may be for several messages.
    const waiting = store.keys(WAITING).filter((id) => {
      const other = store.message(id);
      return other && other.to === asked.to && other.cardId === asked.cardId && other.createdAt <= asked.createdAt;
    });
    if (!waiting.length) return;
    const channel = store.get<string>(`${WAITING}${waiting[0]}`)!;
    const done = () => store.tx(() => waiting.forEach((id) => store.set(`${WAITING}${id}`, null)));
    try {
      const agent = store.agent(message.from);
      const thread = asked.cardId ? channel : undefined;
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

  /** Makes the threads of a card say what the card needs now. */
  private async showCard(company: Company, cardId: string) {
    const { store } = this;
    const card = this.engine.card(cardId);
    const pm = this.engine.byRole(company.id, "pm");
    const isOver = card.column === "done" || card.column === "cancelled";
    const need = isOver ? null : card.needsYou;
    const key = need && needKey(card);

    for (const { agent, thread } of this.threadsOf(card)) {
      if (!thread.shown || thread.shown === key) continue;
      const hook = thread.buttons && this.roomOf(agent)!.hooks[thread.buttons.agentId];
      if (hook) await this.discord.removeButtons(hook, thread.buttons!.message, thread.id).catch((error) => this.giveUp("couldn't remove old buttons", error));
      this.changeThread(agent, cardId, { shown: null, buttons: null });
    }
    if (need?.reason === "stuck" && !need.messageId) return this.tellHold(company, pm, need.text);

    if (need && !this.isShown(card)) {
      const question = openQuestion(this.engine, card);
      const from = (question && store.agent(question.from)) ?? pm;
      const isNew = !this.threadOf(from, cardId);
      if (isNew) {
        const line = {
          question: `I have a question about ${nameOfCard(card)}.`,
          stuck: `We're stuck on ${nameOfCard(card)}, and need your word.`,
          failed: `Something went wrong on ${nameOfCard(card)}.`,
          approval: `${nameOfCard(card).replace("c", "C")}, is finished and waits for your approval.`,
        }[need.reason];
        const message = await this.postAs(company, from, { content: line });
        const { channel } = this.roomOf(from)!;
        const id = await this.discord.startThread(channel, message, `${card.number} · ${card.title}`);
        store.tx(() => {
          store.set(threadKey(from, cardId), { id, channel, shown: null, buttons: null, closed: false } satisfies Thread);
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
          ? [{ id: `approve:${card.id}`, label: company.settings.deployCommand ? "Approve and deploy" : "Approve", look: "good" }, { id: `changes:${card.id}`, label: "Ask for changes", look: "plain" }]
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
        const message = await this.postInThread(company, from, cardId, { ...part, content: mention ? `${part.content}\n\n<@${mention}>` : part.content, mention, buttons: isLast ? buttons : undefined });
        if (isLast) this.changeThread(from, cardId, { shown: key, closed: false, buttons: buttons ? { agentId: from.id, message } : null });
      }
      return;
    }
    const theirs = this.threadOf(pm, cardId);
    if (theirs && card.column === "deploying" && !theirs.merged) {
      await this.postInThread(company, pm, cardId, { content: `Merged into ${plain(company.defaultBranch)}. It's going live now.` });
      this.changeThread(pm, cardId, { merged: true });
    }
    if (!isOver) return;

    const merged = `merged into ${plain(company.defaultBranch)}.`;
    for (const { agent, thread } of this.threadsOf(card)) {
      if (thread.closed) continue;
      if (card.column === "cancelled") await this.postInThread(company, agent, cardId, { content: "This card was cancelled." });
      else if (agent.id === pm.id) await this.postInThread(company, pm, cardId, { content: card.deployed ? "It's live." : merged.replace("m", "M") });
      this.changeThread(agent, cardId, { closed: true });
      await this.discord.archive(thread.id).catch((error) => this.giveUp("couldn't put a thread away", error));
    }
    if (!theirs && card.column === "done" && store.get(`discord:told:${cardId}`) === null) {
      // Nothing about it was in the PM's channel, so this is the first the owner hears of it being finished.
      for (const content of pieces([`${nameOfCard(card).replace("c", "C")}, is finished and ${merged}`, card.report].filter(Boolean).join("\n\n"))) await this.postAs(company, pm, { content });
      store.set(`discord:told:${cardId}`, true);
    }
  }

  /** Posts an idea that is open, and says on the post what became of it once the owner has decided. */
  private async showIdea(company: Company, ideaId: string) {
    const { store } = this;
    const idea = store.idea(ideaId)!;
    const agent = store.agents(company.id).find(({ role }) => role === (idea.by ?? "muse"));
    if (!agent) return;
    const post = store.get<IdeaPost>(ideaKey(ideaId));
    const room = post && this.roomsOf(company.id).find(({ channel }) => channel === post.channel);
    // Ideas are short enough for one message.
    const content = pieces([`**Idea ${idea.number}: ${plain(idea.title)}**`, idea.summary && plain(idea.summary), idea.body].filter(Boolean).join("\n\n"), MAX_MESSAGE - 100)[0]!;
    if (idea.status === "open") {
      if (room || !this.roomOf(agent)) return;
      const buttons: Post["buttons"] = [{ id: `make-card:${ideaId}`, label: "Make it a card", look: "good" }, { id: `pass:${ideaId}`, label: "Pass", look: "plain" }];
      const message = await this.postAs(company, agent, { content, buttons });
      store.set(ideaKey(ideaId), { channel: this.roomOf(agent)!.channel, message, said: null } satisfies IdeaPost);
      return;
    }
    const said = becameOf(idea, idea.cardId ? store.card(idea.cardId) : null);
    const hook = room?.hooks[agent.id];
    if (!post || !hook || post.said === said) return;
    await this.discord.removeButtons(hook, post.message, undefined, `${content}\n\n-# ${said}`);
    store.set(ideaKey(ideaId), { ...post, said });
  }

  /** It holds back the whole company, so it's for the channel, and each reason once a day is enough. */
  private async tellHold(company: Company, pm: Agent, text: string) {
    const day = new Date().toDateString();
    const { told } = this.officeOf(company.id)!;
    const texts = told?.day === day ? told.texts : [];
    if (texts.includes(text)) return;
    await this.postAs(company, pm, { content: text });
    this.change(company.id, { told: { day, texts: [...texts, text] } });
  }

  /** Posts in the thread of a card that is in somebody's channel. If the owner removed it, the next try makes a new one. */
  private async postInThread(company: Company, agent: Agent, cardId: string, post: Post): Promise<string> {
    try {
      return await this.postAs(company, agent, { ...post, thread: this.threadOf(agent, cardId)!.id });
    } catch (error) {
      if (refusal(error)?.gone) this.store.set(threadKey(agent, cardId), null);
      throw error;
    }
  }

  /** Posts in somebody's channel, or a thread in it, with their own name and face. */
  private async postAs(company: Company, agent: Agent, post: Post): Promise<string> {
    if (!this.roomOf(agent)) await this.openRoom(company, agent);
    const hook = await this.hookOf(company, agent);
    try {
      return await this.send(hook, post);
    } catch (error) {
      // 10015: somebody removed it on Discord.
      if (refusal(error)?.code !== 10015) throw error;
      const room = this.roomOf(agent)!;
      const { [agent.id]: _, ...hooks } = room.hooks;
      this.store.set(roomKey(agent), { ...room, hooks });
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
    const { channel, hooks } = this.roomOf(agent)!;
    const known = hooks[agent.id];
    if (known?.look === look) return known;
    const hook = known ?? (await this.discord.createHook(channel, agent.name, face));
    // Looking a little out of date is better than saying nothing.
    if (known) await this.discord.updateHook(known, agent.name, face).catch((error) => this.warn("couldn't change a face", error));
    const next = { id: hook.id, token: hook.token, look };
    this.store.set(roomKey(agent), { ...this.roomOf(agent)!, hooks: { ...hooks, [agent.id]: next } });
    return next;
  }

  // ---- What is where

  private get store() {
    return this.engine.store;
  }
  private officeOf(companyId: string): Office | null {
    return this.store.get<Office>(officeKey(companyId));
  }
  private roomOf(agent: Agent): Room | null {
    return this.store.get<Room>(roomKey(agent));
  }
  private roomsOf(companyId: string): Room[] {
    return this.store.agents(companyId).flatMap((agent) => this.roomOf(agent) ?? []);
  }
  private change(companyId: string, patch: Partial<Office>) {
    this.store.set(officeKey(companyId), { ...this.officeOf(companyId)!, ...patch });
  }
  private threadOf(agent: Agent, cardId: string): Thread | null {
    const thread = this.store.get<Thread>(threadKey(agent, cardId));
    // One in a channel that was removed is gone too.
    return thread && thread.channel === this.roomOf(agent)?.channel ? thread : null;
  }
  /** The threads of a card, with whose channel each is in. */
  private threadsOf({ id, companyId }: Card): { agent: Agent; thread: Thread }[] {
    return this.store.agents(companyId).flatMap((agent) => {
      const thread = this.threadOf(agent, id);
      return thread ? [{ agent, thread }] : [];
    });
  }
  private changeThread(agent: Agent, cardId: string, patch: Partial<Thread>) {
    this.store.set(threadKey(agent, cardId), { ...this.threadOf(agent, cardId)!, ...patch });
  }
  /** In any thread, because the PM's may still have a question of somebody else, from when the team posted there too. */
  private isShown(card: Card): boolean {
    return this.threadsOf(card).some(({ thread }) => thread.shown === needKey(card));
  }
  private whereToTalk(companyId: string): string {
    return `To talk, write to ${this.engine.byRole(companyId, "pm").name} in <#${this.officeOf(companyId)!.channel}>.`;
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
      for (const agent of store.agents(id)) {
        const room = this.roomOf(agent);
        if (room && !there.has(room.channel)) store.set(roomKey(agent), null);
      }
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

  /** What Discord refuses would be refused again, also when the thing is gone. Without a connection it's tried again. */
  private giveUp(what: string, error: unknown) {
    if (!refusal(error)) throw error;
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

const becameOf = ({ status }: Idea, card: Card | null) => (status === "card" && card ? `On the board as card ${card.number}.` : "Passed.");

function openQuestion({ store }: Engine, { needsYou }: Card): Message | null {
  return needsYou?.messageId ? store.message(needsYou.messageId) : null;
}
