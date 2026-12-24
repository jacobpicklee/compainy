// What the browser knows about one company, and how events change it. Pure, so
// live updates, catch-up after a lost connection and tests all share it.
import { isInTheWay } from "../../shared/types.ts";
import type {
  Actor, Agent, Card, Column, Company, CompanyEvent, CompanySnapshot, EventBody, Message, Task, Turn,
} from "../../shared/types.ts";

export interface FeedItem {
  seq: number;
  at: number;
  actor: Actor;
  /** Who a message was for. */
  to: Actor | null;
  text: string;
  /** An agent's own words. */
  quote: string | null;
  cardId: string | null;
  tone: "normal" | "good" | "bad" | "needs";
}

export interface CompanyState {
  company: Company | null;
  agents: Record<string, Agent>;
  cards: Record<string, Card>;
  tasks: Record<string, Task>;
  messages: Record<string, Message>;
  turns: Record<string, Turn>;
  /** When the oldest turn we have started, if there are older ones we don't have. */
  turnsSince: number | null;
  /** Newest first. */
  feed: FeedItem[];
  lastSeq: number;
}

const FEED_LIMIT = 200;
/** How many turns a snapshot holds at most. */
const TURNS_IN_SNAPSHOT = 200;

export const EMPTY: CompanyState = {
  company: null, agents: {}, cards: {}, tasks: {}, messages: {}, turns: {}, turnsSince: null, feed: [], lastSeq: 0,
};

const byId = <T extends { id: string }>(items: T[]): Record<string, T> =>
  Object.fromEntries(items.map((item) => [item.id, item]));

export function fromSnapshot(s: CompanySnapshot): CompanyState {
  return {
    company: s.company,
    agents: byId(s.agents),
    cards: byId(s.cards),
    tasks: byId(s.tasks),
    messages: byId(s.messages),
    turns: byId(s.turns),
    turnsSince: s.turns.length >= TURNS_IN_SNAPSHOT ? (s.turns[0]?.startedAt ?? null) : null,
    feed: [],
    lastSeq: s.lastSeq,
  };
}

/** Puts one whole object in place of the old one. */
function upsert(state: CompanyState, body: EventBody): CompanyState {
  switch (body.type) {
    case "company.updated":
      return { ...state, company: body.company };
    case "agent.updated":
      return { ...state, agents: { ...state.agents, [body.agent.id]: body.agent } };
    case "agent.activity": {
      const agent = state.agents[body.agentId];
      if (!agent) return state;
      return { ...state, agents: { ...state.agents, [agent.id]: { ...agent, activity: body.activity } } };
    }
    case "card.updated":
      return { ...state, cards: { ...state.cards, [body.card.id]: body.card } };
    case "task.updated":
      return { ...state, tasks: { ...state.tasks, [body.task.id]: body.task } };
    case "message.updated":
      return { ...state, messages: { ...state.messages, [body.message.id]: body.message } };
    case "turn.updated":
      return { ...state, turns: { ...state.turns, [body.turn.id]: body.turn } };
    default:
      return state;
  }
}

/** Applies a stored event once. Repeats and events from the past change nothing. */
export function applyEvent(state: CompanyState, event: CompanyEvent): CompanyState {
  if (event.companyId === null || event.seq <= state.lastSeq) return state;
  const item = describe(state, event);
  return {
    ...upsert(state, event.body),
    feed: item ? [item, ...state.feed].slice(0, FEED_LIMIT) : state.feed,
    lastSeq: event.seq,
  };
}

/**
 * Applies an object the server sent back in reply to a request. Its event may
 * already have arrived, or even a later one, so never go backwards.
 */
export function applyReply(state: CompanyState, body: EventBody): CompanyState {
  if (body.type === "card.updated") {
    const old = state.cards[body.card.id];
    if (old && old.updatedAt > body.card.updatedAt) return state;
  }
  if (body.type === "message.updated" && state.messages[body.message.id]) return state;
  if (body.type === "agent.updated") {
    const old = state.agents[body.agent.id];
    if (old) return upsert(state, { type: "agent.updated", agent: { ...body.agent, activity: old.activity } });
  }
  return upsert(state, body);
}

/** The feed for events that happened before the snapshot, newest first. */
export const feedFromHistory = (events: CompanyEvent[]): FeedItem[] => events.reduce(applyEvent, EMPTY).feed;

/** From left to right on the task board. Cancelled cards have their own place, and so does what is being deployed. */
export const BOARD: Column[] = ["inbox", "pm_review", "design", "in_progress", "qa", "approval", "done"];

export const COLUMN_NAMES: Record<Column, string> = {
  inbox: "Inbox",
  pm_review: "PM review",
  design: "Design",
  in_progress: "In progress",
  qa: "QA",
  approval: "Approval",
  deploying: "Deploying",
  done: "Done",
  cancelled: "Cancelled",
};

export const isOpen = (card: Card) => card.column !== "done" && card.column !== "cancelled";
/** The team can still work on it. */
export const isUnmerged = (card: Card) => isOpen(card) && card.column !== "deploying";
export const needsOwner = (card: Card) => card.needsYou !== null && isOpen(card);

/** Finished, and merged by itself once the project's check has passed again. */
export const isMerging = (card: Card) => card.column === "qa" && card.merging === true;

/** The cards that have to be finished before anybody begins with this one, also with a mock-up. */
export const waitingFor = ({ id, column, waitsFor = [] }: Card, { cards, tasks }: Pick<CompanyState, "cards" | "tasks">): Card[] =>
  (column === "design" || column === "in_progress") && (tasks[id]?.status ?? "todo") === "todo" ? waitsFor.flatMap((other) => cards[other] ?? []).filter(isInTheWay).sort((a, b) => a.number - b.number) : [];

/** Whoever built the card, or would now. The owner can write to them about it. */
export function developerOf({ id }: Card, { agents, tasks }: Pick<CompanyState, "agents" | "tasks">) {
  const agent = agents[tasks[id]?.assigneeId ?? ""];
  return agent && !agent.away ? agent : Object.values(agents).find(({ role }) => role === "senior_dev");
}

/** One line for the feed, or null when the change isn't worth a line. */
function describe(before: CompanyState, { seq, at, body }: CompanyEvent): FeedItem | null {
  const item = (actor: Actor, text: string, cardId: string | null, more: Partial<FeedItem> = {}): FeedItem => ({
    seq, at, actor, text, cardId, to: null, quote: null, tone: "normal", ...more,
  });
  switch (body.type) {
    case "card.updated": {
      const { card } = body;
      const old = before.cards[card.id];
      if (card.needsYou && (card.needsYou.reason !== old?.needsYou?.reason || card.needsYou.text !== old.needsYou.text))
        return item("system", card.needsYou.text, card.id, { tone: "needs" });
      if (!old) return Math.abs(at - card.createdAt) < 5000 ? item("user", "added a card", card.id) : null;
      if (old.column === card.column) return null;
      if (card.column === "done") return item("system", card.deployed ? "Finished and live" : "Finished and merged", card.id, { tone: "good" });
      if (card.column === "cancelled") return item("user", "cancelled the card", card.id);
      if (isMerging(card)) return item("system", "Ready to be merged, after one more check", card.id, { tone: "good" });
      return item("system", `Moved to ${COLUMN_NAMES[card.column]}`, card.id);
    }
    case "task.updated": {
      const { task } = body;
      const old = before.tasks[task.id];
      if (!old || old.status === task.status) return null;
      const name = task.id === task.cardId ? task.title : `task ${task.number}, ${task.title}`;
      if (task.status === "in_progress") return item(task.assigneeId, `started ${name}`, task.cardId);
      if (task.status === "merged") return item("system", `Finished: ${name}`, task.cardId, { tone: "good" });
      if (task.status === "changes_requested") return item("system", `Back to the developer: ${name}`, task.cardId, { tone: "bad" });
      return null;
    }
    case "message.updated": {
      const { message } = body;
      if (before.messages[message.id]) return null;
      const verb = { question: "asked", answer: "answered", handoff: "handed over to", report: "reported to", chat: "wrote to" };
      return item(message.from, verb[message.kind], message.cardId, {
        to: message.to,
        quote: message.bubble ?? shorten(message.body),
      });
    }
    case "log":
      return item(body.agentId ?? "system", body.text, body.cardId, { tone: body.level === "info" ? "normal" : "bad" });
    default:
      return null;
  }
}

export const shorten = (text: string) => {
  const line = text.replace(/^\s*[-*] +(\[[ x]\] )?/gm, "").replace(/[#*`>]/g, "").replace(/\s+/g, " ").trim();
  return line.length > 120 ? `${line.slice(0, 119).trimEnd()}…` : line;
};
