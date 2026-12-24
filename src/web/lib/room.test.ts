import { describe, expect, test } from "bun:test";
import type { Agent, Card, Company, NeedsYou } from "../../shared/types.ts";
import { agent, card, company, message, snapshot, turn } from "./fixtures.ts";
import { colourOf, happenings, noticesFor, roomOf, visits } from "./room.ts";
import { fromSnapshot } from "./state.ts";

const person = (role: Agent["role"], name: string, more: Partial<Agent> = {}) => agent({ id: role, role, name, ...more });
const agents = [person("qa", "Juno"), person("pm", "Mabel"), person("reviewer", "Odile"), person("senior_dev", "Petra"), person("uiux", "Linnea")];
const office = (more: Parameters<typeof snapshot>[0]) => fromSnapshot(snapshot({ agents, ...more }));
const needing = (number: number, needsYou: Partial<NeedsYou>, more: Partial<Card> = {}) =>
  card({ id: `c${number}`, number, column: "qa", needsYou: { reason: "question", text: "Hm?", messageId: null, ...needsYou }, ...more });
const who = (state: ReturnType<typeof office>) => Object.fromEntries(Object.entries(visits(state)).map(([id, cards]) => [id, cards.map(({ number }) => number)]));

describe("who comes to the owner's desk", () => {
  test("whoever asked, also when they are stuck", () => {
    const messages = [message({ id: "m1", from: "uiux" }), message({ id: "m2", from: "reviewer" })];
    expect(who(office({ messages, cards: [needing(1, { messageId: "m1" }), needing(2, { reason: "stuck", messageId: "m2" })] }))).toEqual({ uiux: [1], reviewer: [2] });
  });

  test("for a question that's too old to be loaded, whoever waits on the card, or else the PM", () => {
    const waiting = person("senior_dev", "Petra", { activity: { state: "waiting", detail: null, cardId: "c1", taskId: null, since: 0 } });
    const cards = [needing(1, { messageId: "old" }), needing(2, { messageId: "older" })];
    expect(who(office({ agents: [agents[1]!, waiting], cards }))).toEqual({ senior_dev: [1], pm: [2] });
  });

  test("the PM for work to approve, once, with the oldest card first", () => {
    const approval = { reason: "approval" } as const;
    expect(who(office({ cards: [needing(7, approval, { column: "approval" }), needing(3, approval, { column: "approval" })] }))).toEqual({ pm: [3, 7] });
  });

  test("whoever couldn't finish, by name or by their last bad turn", () => {
    const turns = [
      turn({ id: "u1", cardId: "c2", agentId: "reviewer", startedAt: 1, outcome: "error" }),
      turn({ id: "u2", cardId: "c2", agentId: "qa", startedAt: 2, outcome: "max_turns" }),
      turn({ id: "u3", cardId: "c2", agentId: "pm", startedAt: 3, outcome: "completed" }),
    ];
    const cards = [needing(1, { reason: "failed", text: "Linnea couldn't finish. No idea why." }), needing(2, { reason: "failed" }), needing(3, { reason: "failed" })];
    expect(who(office({ turns, cards }))).toEqual({ uiux: [1], qa: [2], pm: [3] });
  });

  test("nobody for work held by the daily limit, or for a card that's over", () => {
    expect(who(office({ cards: [needing(1, { reason: "stuck" }), needing(2, { reason: "failed" }, { column: "cancelled" })] }))).toEqual({});
  });
});

describe("the room", () => {
  test("shows the team in order, with what they do", () => {
    const busy = person("qa", "Juno", { activity: { state: "running", detail: "Running bun test", cardId: "c1", taskId: null, since: 0 } });
    const { team } = roomOf(office({ agents: [busy, ...agents.slice(1)] }), 0);
    expect(team.map(({ role }) => role)).toEqual(["pm", "senior_dev", "qa", "reviewer", "uiux"]);
    expect(team[2]).toMatchObject({ state: "running", asking: false, about: "Juno, QA. Running bun test, for card 1, Undo" });
    expect(team[0]?.about).toBe("Mabel, Project Manager. Free right now");
  });

  test("gives each developer a desk of their own, with their own paper on it", () => {
    const now = new Date(2026, 5, 10, 15).getTime();
    const usage = (estimatedUsd: number) => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd });
    const turns = [turn({ id: "a", agentId: "senior_dev", startedAt: now, usage: usage(3) }), turn({ id: "b", agentId: "d2", startedAt: now, usage: usage(0.5) })];
    const { team, paperwork } = roomOf(office({ agents: [...agents, person("senior_dev", "Cornelis", { id: "d2" }), person("janitor", "Osric")], turns }), now);
    expect(team.map(({ name, place }) => [name, place])).toEqual([
      ["Mabel", "pm"], ["Petra", "senior_dev"], ["Cornelis", "second_dev"], ["Juno", "qa"], ["Odile", "reviewer"], ["Linnea", "uiux"], ["Osric", "closet"],
    ]);
    expect(paperwork).toEqual({ senior_dev: 2, second_dev: 1 });
  });

  test("has nobody in it who left, and nobody who left comes to the owner", () => {
    const left = [person("infosec", "Bram", { away: true }), person("architect", "Anselm", { away: true })];
    const state = office({ agents: [...agents, ...left], cards: [needing(1, { reason: "failed", text: "Anselm couldn't finish." })] });
    expect(roomOf(state, 0).team.map(({ role }) => role)).toEqual(["pm", "senior_dev", "qa", "reviewer", "uiux"]);
    expect(who(state)).toEqual({ pm: [1] });
  });

  test("hangs every card that isn't cancelled on the board, and counts the papers in the tray", () => {
    const cards = [
      needing(1, { reason: "approval" }, { column: "approval" }), card({ id: "c2", number: 2 }), card({ id: "c3", number: 3, column: "cancelled" }),
      card({ id: "c4", number: 4, column: "done", updatedAt: 1 }), card({ id: "c5", number: 5, column: "done", updatedAt: 2 }),
    ];
    const room = roomOf(office({ cards }), 0);
    const [one, two, , four, five] = cards.map(colourOf) as [string, string, string, string, string];
    expect(room.notes).toEqual([[two], [], [], [], [], [one], [five, four]]);
    expect(room.papers).toBe(1);
    expect(room.team[0]).toMatchObject({ asking: true, about: "Mabel, Project Manager. Waiting for you at your desk" });
  });

  test("piles up paper for work done today", () => {
    const now = new Date(2026, 5, 10, 15).getTime();
    const usage = (estimatedUsd: number) => ({ inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd });
    const turns = [
      turn({ id: "a", agentId: "senior_dev", startedAt: now - 1000, usage: usage(3) }), turn({ id: "b", agentId: "senior_dev", startedAt: now - 500, usage: usage(2) }),
      turn({ id: "c", agentId: "qa", startedAt: now - 500, usage: usage(0.4) }), turn({ id: "d", agentId: "pm", startedAt: now - 86_400_000, usage: usage(9) }),
    ];
    expect(roomOf(office({ turns }), now).paperwork).toEqual({ senior_dev: 3, qa: 1 });
  });
});

describe("what people act out", () => {
  const state = office({});
  const now = 100_000;
  const after = (...messages: Parameters<typeof message>[0][]) => Object.fromEntries(messages.map((more) => [more!.id!, message({ createdAt: now, ...more })]));

  test("a walk for a message between colleagues, and words for the owner", () => {
    const messages = after(
      { id: "2", from: "pm", to: "user", bubble: null, body: "**Which** one?" },
      { id: "1", from: "pm", to: "reviewer", bubble: "All yours!", createdAt: now - 5 },
    );
    expect(happenings({}, messages, state.agents, now)).toEqual([{ from: "pm", to: "reviewer", text: "All yours!" }, { from: "pm", to: null, text: "Which one?" }]);
  });

  test("nothing for old, known, silent or the owner's own messages", () => {
    const known = after({ id: "1", to: "reviewer", bubble: "Hi" });
    const messages = {
      ...after({ id: "1", to: "reviewer", bubble: "Hi", answeredAt: now }),
      ...after({ id: "2", to: "reviewer", bubble: "Hi", createdAt: now - 60_000 }, { id: "3", to: "reviewer" }, { id: "4", from: "user", to: "pm", bubble: "Hi" }),
    };
    expect(happenings(known, messages, state.agents, now)).toEqual([]);
  });
});

test("signs say what nobody comes to tell, the most important first", () => {
  const when = () => "14:30";
  const co = (more: Partial<Company>): Company => ({ ...company, ...more });
  expect(noticesFor({ lost: false, pause: null, company, todayUsd: 19, when })).toEqual([]);
  expect(noticesFor({ lost: true, pause: { reason: "82% used.", until: 1 }, company: co({ decorating: { state: "working", error: null } }), todayUsd: 20, when }).map(({ short }) => short)).toEqual([
    "No connection", "On hold until 14:30", "Daily limit used up", "Decorating",
  ]);
  expect(noticesFor({ lost: false, pause: { reason: "Extra usage.", until: null }, when })[0]).toMatchObject({ short: "On hold", long: expect.stringContaining("Extra usage. Work starts") });
  expect(noticesFor({ lost: false, pause: null, company: co({ decorating: { state: "failed", error: "No." } }), when })).toEqual([]);
});
