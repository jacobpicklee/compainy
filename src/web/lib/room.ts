// What a company's state looks like as a room: who does what, who stands at the owner's
// desk, and what hangs on the wall. Pure, so it can be tested without a browser.
import type { Agent, Card, Company, EngineStatus, Message, Role } from "../../shared/types.ts";
import { lookOf } from "../office/looks.ts";
import type { Teammate } from "../office/room.tsx";
import { BOARD, isUnmerged, needsOwner, shorten, type CompanyState } from "./state.ts";
import { DOING, ROLE_NAMES, teamOf } from "./text.ts";

const NOTES = ["#f6d55c", "#f2a0b5", "#9fd0ea", "#b5d98a", "#f5b87f", "#cbb5ea"];
/** A card or an idea keeps its colour wherever it hangs. */
export const colourOf = ({ number }: Pick<Card, "number">) => NOTES[number % NOTES.length]!;

const byNumber = (a: Card, b: Card) => a.number - b.number;
const newestFirst = (a: Card, b: Card) => b.updatedAt - a.updatedAt;

/** The cards in one column of the board, in the order they hang there. */
export const cardsIn = (state: Pick<CompanyState, "cards">, column: Card["column"]) =>
  Object.values(state.cards).filter((card) => card.column === column).sort(column === "done" || column === "cancelled" ? newestFirst : byNumber);

/** Ideas to decide about, the newest first. */
export const openIdeas = ({ ideas }: Pick<CompanyState, "ideas">) => Object.values(ideas).filter(({ status }) => status === "open").sort((a, b) => b.number - a.number);

// ---- Who comes to the owner ------------------------------------------------

/** Held back by the daily limit: there's nobody to answer, so nobody comes. A sign on the wall says it. */
export const isHeld = (card: Card) => card.needsYou?.reason === "stuck" && card.needsYou.messageId === null;

/** Cards that somebody comes to the owner for. */
export const isWaiting = (card: Card) => needsOwner(card) && !isHeld(card);

type Known = Pick<CompanyState, "agents" | "cards" | "messages" | "turns">;

/** Who comes to the owner's desk about a card. */
export function visitorFor(card: Card, state: Known): Agent | undefined {
  const agents = teamOf(Object.values(state.agents));
  const pm = agents.find(({ role }) => role === "pm");
  const { reason, messageId, text } = card.needsYou!;
  // Nobody on the team deploys, so nobody else can have failed at it.
  if (reason === "approval" || card.column === "deploying") return pm;
  if (messageId) {
    const asked = state.messages[messageId];
    // Old messages aren't loaded. Whoever waits on this card is the one who asked.
    return agents.find(({ id }) => id === asked?.from) ?? agents.find(({ activity }) => activity.state === "waiting" && activity.cardId === card.id) ?? pm;
  }
  // The explanation starts with the name. Otherwise it's whoever had the last bad turn.
  const named = agents.find(({ name }) => text.startsWith(`${name} `));
  const turn = Object.values(state.turns).filter((turn) => turn.cardId === card.id && turn.outcome && turn.outcome !== "completed").sort((a, b) => b.startedAt - a.startedAt)[0];
  return named ?? agents.find(({ id }) => id === turn?.agentId) ?? pm;
}

/** The cards each person comes for, oldest card first. */
export function visits(state: Known): Record<string, Card[]> {
  const all: Record<string, Card[]> = {};
  for (const card of Object.values(state.cards).filter(isWaiting).sort(byNumber)) {
    const visitor = visitorFor(card, state);
    if (visitor) (all[visitor.id] ??= []).push(card);
  }
  return all;
}

// ---- The room --------------------------------------------------------------

/** Nobody would know what "waiting" is for, so this says it. */
export function doing({ activity }: Agent, cards: CompanyState["cards"]): string {
  const card = activity.cardId ? cards[activity.cardId] : undefined;
  return `${activity.detail ?? DOING[activity.state]}${card ? `, for card ${card.number}, ${card.title}` : ""}`;
}

export interface RoomState {
  team: Teammate[];
  /** The colours of the cards in each column. */
  notes: string[][];
  /** The colours of the open ideas, or null when there's no board for them. */
  ideas: string[] | null;
  /** How many cards wait for approval. */
  papers: number;
  paperwork: Partial<Record<Role, number>>;
}

export function roomOf(state: CompanyState, now: number): RoomState {
  const asking = visits(state);
  const team = teamOf(Object.values(state.agents));
  return {
    team: team.map((agent) => ({
      id: agent.id, role: agent.role, name: agent.name, look: lookOf(agent), state: agent.activity.state, asking: agent.id in asking,
      about: `${agent.name}, ${ROLE_NAMES[agent.role]}. ${agent.id in asking ? "Waiting for you at your desk" : doing(agent, state.cards)}`,
    })),
    // The wall has room for the usual columns, so what is being deployed hangs with what was just approved.
    notes: BOARD.map((column) => [...cardsIn(state, column), ...(column === "approval" ? cardsIn(state, "deploying") : [])].map(colourOf)),
    ideas: team.some(({ role }) => role === "muse" || role === "coach") || Object.keys(state.ideas).length ? openIdeas(state).map(colourOf) : null,
    papers: cardsIn(state, "approval").filter(isWaiting).length,
    paperwork: paperwork(state, now),
  };
}

/** Dollars of work in a day that make the next pile. */
const PILES = [0, 1, 4];
function paperwork({ agents, turns }: CompanyState, now: number): RoomState["paperwork"] {
  const today = new Date(now).setHours(0, 0, 0, 0);
  const used: Partial<Record<Role, number>> = {};
  for (const { agentId, startedAt, usage } of Object.values(turns)) {
    const role = agents[agentId]?.role;
    if (role && startedAt >= today) used[role] = (used[role] ?? 0) + (usage?.estimatedUsd ?? 0);
  }
  return Object.fromEntries(Object.entries(used).map(([role, usd]) => [role, PILES.filter((from) => usd > from).length]));
}

/** The design the team works by now: of open cards, the one furthest from done that has one. */
export function currentPlans(state: CompanyState): Card[] {
  const order = ["design", "in_progress", "qa", "approval"];
  return Object.values(state.cards)
    .filter((card) => card.design && isUnmerged(card))
    .sort((a, b) => order.indexOf(a.column) - order.indexOf(b.column) || newestFirst(a, b));
}

// ---- What just happened ----------------------------------------------------

/** Older than this is history, such as what arrives after a lost connection. */
const FRESH_MS = 30_000;
const LONGEST = 150;

export interface Happening {
  from: string;
  /** A colleague, or null for the owner. */
  to: string | null;
  text: string;
}

/** The messages that people act out, when `after` follows `before`. */
export function happenings(before: CompanyState["messages"], after: CompanyState["messages"], agents: CompanyState["agents"], now: number): Happening[] {
  if (before === after) return [];
  return Object.values(after)
    .filter((message) => !before[message.id] && now - message.createdAt < FRESH_MS)
    .sort((a, b) => a.createdAt - b.createdAt)
    .flatMap((message): Happening[] => {
      const { from, to, bubble } = message;
      if (!agents[from]) return [];
      if (to === "user") return [{ from, to: null, text: cut(bubble ?? shorten(message.body)) }];
      return agents[to] && to !== from && bubble ? [{ from, to, text: cut(bubble) }] : [];
    });
}
const cut = (text: string) => (text.length > LONGEST ? `${text.slice(0, LONGEST - 1).trimEnd()}…` : text);

export const lastWords = (agentId: string, messages: CompanyState["messages"]): Message | undefined =>
  Object.values(messages).filter(({ from }) => from === agentId).sort((a, b) => b.createdAt - a.createdAt)[0];

// ---- Signs -----------------------------------------------------------------

/** Something the owner should know that nobody comes to tell. */
export interface Notice {
  kind: "lost" | "held" | "limit" | "decorating";
  /** On the sign. */
  short: string;
  /** Read aloud. */
  long: string;
}

export const overLimit = (company: Company, todayUsd: number | undefined) => todayUsd !== undefined && todayUsd >= company.settings.dailyBudgetUsd;

const tidy = (reason: string) => reason.replace(/\.$/, "");

/** The most important one first. `when` writes a time the owner's way. */
export function noticesFor({ lost, pause, company, todayUsd, when }: {
  lost: boolean; pause: EngineStatus["usagePause"]; company?: Company; todayUsd?: number; when(at: number): string;
}): Notice[] {
  const all: Notice[] = [];
  if (lost) all.push({ kind: "lost", short: "No connection", long: "Connection lost. What you see may be out of date. Trying to reconnect." });
  if (pause) {
    const until = pause.until ? ` until ${when(pause.until)}` : "";
    all.push({ kind: "held", short: `On hold${until}`, long: `New work is on hold${until}. ${tidy(pause.reason)}. Work starts again by itself when the limit resets.` });
  }
  if (company && overLimit(company, todayUsd)) all.push({ kind: "limit", short: "Daily limit used up", long: "Today's limit is used up. Nothing new starts until tomorrow, or until you raise it on your computer." });
  if (company?.decorating && company.decorating.state !== "failed") all.push({ kind: "decorating", short: "Decorating", long: "A designer is working on a new look for this office." });
  return all;
}
