// The basement on Discord: a channel where the owner talks with the tech, answers his work orders
// and hears what's wrong with the Mac. Like the companies' part (bot.ts), it only passes things on:
// what happened comes from the event log, and what an order says is asked for when it's shown.
import { BASEMENT, type BasementEventBody, type BasementSnapshot, type Notice, TECH_NAME, type WorkOrder } from "../../shared/basement.ts";
import type { Basement } from "../basement/index.ts";
import { messageOf } from "../errors.ts";
import type { Store } from "../store.ts";
import { type Button, compareIds, type Discord, type Interaction, refusal, type Said } from "./api.ts";
import { answered, canAlways, type Door, onlyInRoom, orderCard, pressId, quoted, readPress } from "./cards.ts";
import { COMMANDS, MODES, status, storage, top } from "./commands.ts";
import { techFace } from "./face.ts";
import { dress, type Dressed } from "./hook.ts";
import { LATE, Notices } from "./notices.ts";
import { aboutUnread, read } from "./read.ts";
import { looksSecret, withoutTokens } from "./secrets.ts";
import { MAX_MESSAGE, pieces } from "./text.ts";

export const TECH_CHANNEL = "tech-support";
const CATEGORY_NAME = "Basement";
const TOPIC = `Talk to ${TECH_NAME}, who looks after this Mac. His work orders and what's wrong with it come here, too.`;
const HELLO = `Hi! I'm ${TECH_NAME}, tech support for this Mac. Ask me how it's doing or what to do about it. When I need your yes for something, a work order comes here. \`/status\` says how things are, and \`/pause\` stops everything.`;

interface Room {
  channel: string;
  category: string;
  hook?: Dressed;
  /** The hello, and the orders that waited when it was made, haven't been posted yet. */
  isNew: boolean;
  /** Which commands Discord knows. */
  commands?: string;
}
/** The message of a work order that isn't over yet. */
interface Card {
  message: string;
  /** Of the order, as the message shows it. */
  rev: number;
  /** Wrong admin passwords in a row, as the message shows them. */
  wrong: number;
}

const CATEGORY = "discord:basement:category";
const ROOM = "discord:basement:room";
/** The last event that has been told. It stays when the channel is made again. */
const SEQ = "discord:basement:seq";
const CARD = "discord:basement:card:";
const seenKey = (channel: string) => `discord:seen:${channel}`;

const NOT_OWNER = "Only the owner of this server can do that.";
const OUT_OF_DATE = "This card is out of date. Use the newest one of this work order.";
const SECRET = "That looked like a password or a token, so I didn't pass it on. I can't delete it: please do, and change it if it was real. No password is ever needed here. What needs your admin password is approved in the basement.";
const PAUSED = `The basement is paused, so ${TECH_NAME} didn't get that. \`/resume\` lets it go on.`;
/** Without an answer for this long, he isn't shown as typing any more. */
const PATIENCE = 10 * 60_000;

/** What of the basement Discord needs. */
export type Downstairs = Pick<Basement, "acting" | "snapshot"> & { tech: Pick<Basement["tech"], "say" | "newConversation" | "stop"> };
/** Where the website is: for all of the owner's devices, if it's shared, and on this Mac. */
export interface Addresses {
  shared: string | null;
  local: string;
}

export interface CellarOptions {
  basement: Downstairs;
  store: Store;
  discord: Discord;
  /** Empty until it's known. */
  owner: () => string;
  addresses: () => Promise<Addresses>;
  isChristmas: () => boolean;
  now: () => number;
  warn: (what: string, error: unknown) => void;
}

/** What is told. The rest is for the room. */
const TOLD = new Set<string>(["basement.order", "basement.said", "basement.notice", "basement.tech", "basement.settings"] satisfies BasementEventBody["type"][]);
export const isTold = (type: string) => TOLD.has(type);

export class Cellar {
  private notices: Notices;
  /** What was missed has been read, so what is heard now comes after it. */
  private listening = false;
  private triedCommands = false;
  /** When the owner last wrote something that has no answer yet. */
  private askedAt: number | null = null;

  constructor(private options: CellarOptions) {
    const { store, basement, now, owner } = options;
    this.notices = new Notices({
      store, now,
      settings: () => basement.acting.records.settings(),
      post: async (content, loud) => void (await this.post(loud ? { content: `<@${owner()}> ${content}`, mention: owner() } : { content })),
    });
  }

  /** From now on, what is heard waits until what was missed has been read. */
  hold() {
    this.listening = false;
  }

  /** The line is open again. */
  async ready() {
    this.triedCommands = false;
    await this.forgetWhatIsGone();
    await this.sync();
    await this.catchUp();
    this.listening = true;
  }

  get hasHeldBack() {
    return this.notices.anyHeld;
  }
  get typingIn(): string | null {
    const { now, basement } = this.options;
    return this.room && this.askedAt !== null && now() - this.askedAt < PATIENCE && !basement.acting.records.paused() ? this.room.channel : null;
  }
  isMine(channel: string) {
    return this.room?.channel === channel;
  }

  // ---- What the owner writes

  async hear(said: Said) {
    if (this.listening) await this.take(said);
  }

  private async take(said: Said) {
    const { store, basement, discord, owner, now } = this.options;
    const { acting, tech } = basement;
    if (said.author !== owner()) return;
    const seen = store.get<string>(seenKey(said.channel));
    if (seen && compareIds(said.id, seen) <= 0) return;
    const { text, unread } = await read(said);
    let problem = aboutUnread(unread);
    store.tx(() => {
      store.set(seenKey(said.channel), said.id);
      if (!text) return;
      if (looksSecret(text)) {
        problem = SECRET;
        acting.log({ tool: "discord", tier: "T0", what: "A message that looked like a password or a token", decision: "refused", by: "discord", result: "It wasn't passed on." });
        acting.records.notice("info", "Something that looked like a password or a token was written on Discord. It wasn't passed on, but it's still there until you delete it.");
        return;
      }
      if (acting.records.paused()) {
        problem = PAUSED;
        return;
      }
      try {
        tech.say(text, "discord");
        this.askedAt = now();
      } catch (error) {
        problem = messageOf(error);
      }
    });
    if (problem) await discord.say(said.channel, withoutTokens(problem));
    if (this.typingIn) discord.typing(said.channel).catch(() => {});
  }

  /** Reads what was written while nobody listened. What is old by now isn't acted on: the owner may not want it any more. */
  private async catchUp() {
    const { store, discord, owner, now } = this.options;
    const { channel } = this.room!;
    try {
      for (;;) {
        const messages = await discord.messagesAfter(channel, store.get<string>(seenKey(channel)) ?? channel);
        const old = messages.filter(({ author, at }) => author === owner() && now() - at > LATE);
        if (old.length) {
          const listed = old.slice(0, 5).map(({ text }) => `- ${!text.trim() ? "a file" : looksSecret(text) ? "something that looked like a password or a token" : quoted(text, 100)}`);
          await discord.say(channel, [`I was away when you wrote this, so ${TECH_NAME} didn't get it. Send it again if you still want it:`, ...listed, ...(old.length > 5 ? [`- and ${old.length - 5} more`] : [])].join("\n"));
          store.set(seenKey(channel), old.at(-1)!.id);
        }
        // Those that were just listed count as seen.
        for (const message of messages) await this.take(message);
        const last = messages.at(-1);
        if (last) store.set(seenKey(channel), last.id);
        if (messages.length < 100) return;
      }
    } catch (error) {
      if (refusal(error)?.gone !== false) throw error;
      this.options.warn("couldn't read what was missed in the basement", error);
    }
  }

  // ---- Buttons and commands. They don't wait for what is being posted.

  async pressed(interaction: Interaction, by: string, message: string, button: string) {
    const { basement, discord } = this.options;
    const { acting } = basement;
    const { what, order: id, rev } = readPress(button)!;
    if (!this.isOwner(by)) return discord.reply(interaction, NOT_OWNER);
    if (what === "leave") return discord.replace(interaction, "Nothing was approved.");
    if (what === "stay") return discord.replace(interaction, "Still paused.");
    if (what === "resume") {
      await discord.replace(interaction, `The basement goes on. The dial is on ${MODES[acting.records.mode()]}.`);
      return acting.setMode({ paused: false }, "discord");
    }

    // "Make the rule" is on a message of its own, not on the card.
    const problem = this.whyNot(id, rev, what === "rule" ? null : message) ?? (what === "deny" ? null : this.whyNoYes(acting.order(id), what !== "approve"));
    if (problem) return discord.reply(interaction, problem);
    if (what === "always") {
      const { text, detail } = acting.order(id).items[0]!;
      return discord.reply(interaction, `Always allow exactly this? **${quoted(text, 200)}**\n\`\`\`\n${quotedDetail(detail)}\n\`\`\`\nThis work order is approved, and a rule allows the same for 7 days. You can turn the rule off in the basement's runbook.`, {
        buttons: [{ id: pressId("rule", { id, rev }), label: "Make the rule and approve", look: "good" }, { id: pressId("leave"), label: "Never mind", look: "plain" }],
      });
    }
    if (what !== "approve" && what !== "deny" && what !== "rule") return discord.reply(interaction, OUT_OF_DATE);

    // If Discord doesn't take note of the press, nothing is done: the owner sees that it failed.
    if (what === "rule") await discord.replace(interaction, "One moment…");
    else await discord.acknowledge(interaction);
    try {
      await acting.answer(id, { answer: what === "deny" ? "deny" : "approve", rev, ...(what === "rule" && { always: true }) }, { via: "discord" });
      if (what === "rule") await discord.whisper(interaction, "Approved, and the rule is on for 7 days.");
    } catch (error) {
      await discord.whisper(interaction, withoutTokens(messageOf(error)).slice(0, MAX_MESSAGE));
    }
  }

  /** Why this button doesn't count any more, or null. */
  private whyNot(id: string, rev: number, message: string | null): string | null {
    let order: WorkOrder;
    try {
      order = this.options.basement.acting.order(id);
    } catch (error) {
      return messageOf(error);
    }
    if (order.state !== "pending") return answered(order);
    const card = this.cardOf(id);
    return !card || (message !== null && card.message !== message) || card.rev !== rev || order.rev !== rev ? OUT_OF_DATE : null;
  }

  private whyNoYes(order: WorkOrder, always: boolean): string | null {
    const why = onlyInRoom(order);
    if (why) return `Approve it in the basement. ${why}`;
    return always && !canAlways(order) ? "There can't be a rule for this one." : null;
  }

  /** `channel` is where it was typed. They work everywhere on the server: a red button that is only in one place would be a bad one. */
  async command(interaction: Interaction, by: string, channel: string, name: string, choice: string | undefined) {
    const { basement, discord } = this.options;
    const { acting, tech } = basement;
    const { records } = acting;
    const reply = (content: string, more?: { buttons?: Button[]; open?: boolean }) => discord.reply(interaction, withoutTokens(content).slice(0, MAX_MESSAGE), more);
    if (!this.isOwner(by)) return reply(NOT_OWNER);
    // In the tech's channel, these are part of what happened there.
    const open = this.isMine(channel);
    try {
      switch (name) {
        case "status": return await reply(status(basement.snapshot()));
        case "top": return await reply(top(basement.snapshot(), choice));
        case "storage": return await reply(storage(basement.snapshot()));
        case "stop":
          tech.stop();
          return await reply(`${TECH_NAME} stopped. Something that already runs is finished first.`);
        case "pause":
          acting.setMode({ paused: true }, "discord");
          return await reply(`Paused. Nothing runs, and ${TECH_NAME} does nothing until you \`/resume\`. You can still deny work orders.`, { open });
        case "resume":
          if (!records.paused()) return await reply("It isn't paused.");
          return await reply(`Let the basement go on? What was approved before the pause may run then, and ${TECH_NAME} works again.`, {
            buttons: [{ id: pressId("resume"), label: "Resume", look: "good" }, { id: pressId("stay"), label: "Stay paused", look: "plain" }],
          });
        case "mode":
          if (choice !== "observe" && choice !== "assist") return await reply("Only Observe and Assist can be set here. Autopilot is turned on in the basement.");
          acting.setMode({ mode: choice }, "discord");
          return await reply(`The dial is on ${MODES[choice]}.${records.paused() ? " The basement is still paused." : ""}`);
        case "new":
          tech.newConversation("discord");
          this.askedAt = null;
          return await reply(`New conversation. ${TECH_NAME} starts from what he has in his notebook.`, { open });
        default: return await reply("There is no such command any more.");
      }
    } catch (error) {
      if (refusal(error)) throw error;
      await reply(messageOf(error));
    }
  }

  private isOwner(by: string) {
    return by !== "" && by === this.options.owner();
  }

  // ---- What the owner hears

  async sync() {
    const { store } = this.options;
    await this.openRoom();
    for (;;) {
      const events = store.events(BASEMENT, store.get<number>(SEQ)!, 500);
      for (const { seq, body } of events) {
        if (!isTold(body.type)) continue;
        await this.orAgain(() => this.tell(body as BasementEventBody));
        store.set(SEQ, seq);
      }
      if (!events.length) break;
      store.set(SEQ, events.at(-1)!.seq);
    }
    if (this.notices.anyHeld) await this.orAgain(() => this.notices.flush());
  }

  /** Once more if the owner removed the channel meanwhile. What Discord refuses would be refused again. */
  private async orAgain(work: () => Promise<void>) {
    try {
      try {
        await work();
      } catch (error) {
        if (!refusal(error)?.gone) throw error;
        await this.forgetWhatIsGone();
        await this.openRoom();
        await work();
      }
    } catch (error) {
      if (!refusal(error)) throw error;
      this.options.warn("a message from the basement was refused", error);
    }
  }

  private async tell(body: BasementEventBody) {
    if (body.type === "basement.order") await this.showOrder(body.order.id);
    if (body.type === "basement.notice") await this.passOn(body.notice);
    if (body.type === "basement.tech" && body.tech.state === "idle") this.askedAt = null;
    if (body.type === "basement.said" && body.said.from === "tech" && body.said.via === "discord") {
      this.askedAt = null;
      for (const content of pieces(body.said.text)) await this.post({ content });
    }
  }

  private async passOn(notice: Notice) {
    const { wrongPassword, level } = notice;
    if (wrongPassword) {
      const card = this.cardOf(wrongPassword.orderId);
      if (card && card.wrong !== wrongPassword.n) await this.showOrder(wrongPassword.orderId, wrongPassword.n);
      // The owner is typing it, so that is enough. Three in a row is another matter.
      if (level === "warn") return;
    }
    await this.notices.hear(notice);
  }

  /** Makes the message of an order say what is true now. An order that was over before anybody saw it here gets none. */
  private async showOrder(id: string, wrong?: number): Promise<void> {
    const { basement, store, discord } = this.options;
    let order: WorkOrder;
    try {
      order = basement.acting.order(id);
    } catch {
      return store.set(CARD + id, null);
    }
    const card = this.cardOf(id);
    if (!card && order.state !== "pending") return;
    if (card && card.rev === order.rev && wrong === undefined) return;
    const next = { rev: order.rev, wrong: wrong ?? card?.wrong ?? 0 };
    const { content, buttons } = orderCard(order, { door: await this.door("/basement/orders"), wrong: next.wrong });
    const post = { content: withoutTokens(content), buttons };
    const isOver = !["pending", "approved", "running"].includes(order.state);
    if (card) {
      try {
        await this.asTech((hook) => discord.edit(hook, card.message, post));
        return store.set(CARD + id, isOver ? null : { ...card, ...next });
      } catch (error) {
        // 10008: the owner deleted the message, or it's from a webhook that is gone.
        if (refusal(error)?.code !== 10008) throw error;
        store.set(CARD + id, null);
        if (order.state !== "pending") return;
      }
    }
    const message = await this.post(post);
    store.set(CARD + id, { message, ...next } satisfies Card);
  }

  /** On this Mac only, an address is no use as a button on a phone, and Discord may not take it. */
  private async door(path: string): Promise<Door> {
    const { addresses, basement } = this.options;
    const { shared, local } = await addresses();
    if (shared && !basement.acting.records.settings().localOnlyLoopback) return { button: { url: `${shared}${path}`, label: "Open the basement" } };
    return { words: `on the Mac itself: <${local}${path}>` };
  }

  // ---- The channel

  private get room(): Room | null {
    return this.options.store.get<Room>(ROOM);
  }
  private changeRoom(patch: Partial<Room>) {
    this.options.store.set(ROOM, { ...this.room!, ...patch });
  }
  private cardOf(id: string): Card | null {
    return this.options.store.get<Card>(CARD + id);
  }

  private async openRoom() {
    const { store, discord, basement } = this.options;
    let category = store.get<string>(CATEGORY);
    if (!category) store.set(CATEGORY, (category = await discord.createCategory(CATEGORY_NAME)));
    if (!this.room) {
      const channel = await discord.createChannel(category, TECH_CHANNEL, TOPIC);
      store.tx(() => {
        store.set(ROOM, { channel, category, isNew: true } satisfies Room);
        store.set(seenKey(channel), channel);
        if (store.get(SEQ) === null) store.set(SEQ, store.lastSeq());
        // They were in the channel before this one.
        for (const id of store.keys(CARD)) store.set(CARD + id, null);
      });
    } else if (this.room.category !== category) {
      await discord.updateChannel(this.room.channel, category, TECH_CHANNEL, TOPIC).catch((error) => {
        if (refusal(error)?.gone !== false) throw error;
        this.options.warn("couldn't move the basement's channel", error);
      });
      this.changeRoom({ category });
    }
    await this.registerCommands();
    if (!this.room!.isNew) return;
    await this.post({ content: HELLO });
    this.changeRoom({ isNew: false });
    const waiting = basement.acting.shown().orders.filter(({ state }) => state === "pending");
    for (const { id } of waiting.sort((a, b) => a.at - b.at)) await this.showOrder(id);
  }

  private async registerCommands() {
    const { discord, warn } = this.options;
    const commands = String(Bun.hash(JSON.stringify(COMMANDS)));
    if (this.triedCommands || this.room!.commands === commands) return;
    this.triedCommands = true;
    try {
      await discord.setCommands(COMMANDS);
      this.changeRoom({ commands });
    } catch (error) {
      if (!refusal(error)) throw error;
      warn("the slash commands were refused. The link from `bun run discord` lets the bot have them", error);
    }
  }

  private post(post: { content: string; buttons?: Button[]; mention?: string }): Promise<string> {
    return this.asTech((hook) => this.options.discord.post(hook, { ...post, content: withoutTokens(post.content) }));
  }

  /** With his name and face. */
  private async asTech<T>(work: (hook: Dressed) => Promise<T>): Promise<T> {
    try {
      return await work(await this.hook());
    } catch (error) {
      // 10015: somebody removed it on Discord.
      if (refusal(error)?.code !== 10015) throw error;
      this.changeRoom({ hook: undefined });
      return work(await this.hook());
    }
  }
  private async hook(): Promise<Dressed> {
    const { discord, isChristmas, warn } = this.options;
    const { channel, hook: known } = this.room!;
    const hook = await dress(discord, channel, known, TECH_NAME, techFace(isChristmas()), warn);
    if (hook !== known) this.changeRoom({ hook });
    return hook;
  }

  /** What the owner removed is made again, and it's the same when the bot moves to another server. */
  private async forgetWhatIsGone() {
    const { store, discord } = this.options;
    const there = new Set(await discord.channels());
    const category = store.get<string>(CATEGORY);
    if (category && !there.has(category)) store.set(CATEGORY, null);
    if (this.room && !there.has(this.room.channel)) store.set(ROOM, null);
  }
}

const quotedDetail = (detail: string) => detail.replaceAll("`", "'").slice(0, 1200);

/** How the bot stands, for the room. */
export const standing = (connected: boolean): NonNullable<BasementSnapshot["discord"]> => ({ channel: TECH_CHANNEL, connected });
