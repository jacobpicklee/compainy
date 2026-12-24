import { describe, expect, test } from "bun:test";
import { agent, card, event, message, snapshot, task, turn } from "./fixtures.ts";
import { applyEvent, applyReply, feedFromHistory, fromSnapshot, needsOwner } from "./state.ts";

const start = fromSnapshot(snapshot());

describe("applyEvent", () => {
  test("replaces whole objects by id and adds new ones", () => {
    let state = applyEvent(start, event(11, { type: "card.updated", card: card({ title: "Undo a delete" }) }));
    state = applyEvent(state, event(12, { type: "card.updated", card: card({ id: "c2", number: 2 }) }));
    expect(Object.keys(state.cards)).toEqual(["c1", "c2"]);
    expect(state.cards.c1?.title).toBe("Undo a delete");
    expect(state.lastSeq).toBe(12);
    expect(start.cards.c1?.title).toBe("Undo");
  });

  test("goes on past an event from an older version that nobody knows any more", () => {
    const old = { type: "idea.updated", idea: { id: "i1", companyId: "co", title: "A postcard" } } as never;
    expect(applyEvent(start, event(11, old))).toEqual({ ...start, lastSeq: 11 });
    expect(feedFromHistory([event(4, old)])).toEqual([]);
  });

  test("ignores events it has already seen", () => {
    const body = { type: "card.updated", card: card({ title: "Old" }) } as const;
    expect(applyEvent(start, event(10, body))).toBe(start);
    expect(applyEvent(start, event(3, body))).toBe(start);
  });

  test("ignores events that are not stored", () => {
    expect(applyEvent(start, event(99, { type: "card.updated", card: card({ title: "x" }) }, { companyId: null }))).toBe(start);
  });

  test("changes only the activity of an agent, and ignores unknown agents", () => {
    const activity = { state: "typing", detail: "Editing a.ts", cardId: "c1", taskId: null, since: 5 } as const;
    const state = applyEvent(start, event(11, { type: "agent.activity", agentId: "pm", activity }));
    expect(state.agents.pm).toEqual({ ...agent(), activity });
    const after = applyEvent(state, event(12, { type: "agent.activity", agentId: "gone", activity }));
    expect(after.agents).toBe(state.agents);
    expect(after.lastSeq).toBe(12);
  });

  test("moves past event types it doesn't use", () => {
    const state = applyEvent(start, event(11, { type: "something.new" } as never));
    expect(state).toEqual({ ...start, lastSeq: 11 });
  });
});

describe("turns", () => {
  test("come from the snapshot, and an event replaces one when it ends", () => {
    let state = fromSnapshot(snapshot({ turns: [turn()] }));
    state = applyEvent(state, event(11, { type: "turn.updated", turn: turn({ endedAt: 60_000, outcome: "completed" }) }));
    state = applyEvent(state, event(12, { type: "turn.updated", turn: turn({ id: "u2", job: "pm.wrap_up" }) }));
    expect(Object.values(state.turns).map((t) => [t.id, t.outcome])).toEqual([["u1", "completed"], ["u2", null]]);
    expect(state.feed).toEqual([]);
  });

  test("a full snapshot means older turns are missing", () => {
    const turns = Array.from({ length: 200 }, (_, i) => turn({ id: `u${i}`, startedAt: 50 + i }));
    expect(fromSnapshot(snapshot({ turns })).turnsSince).toBe(50);
    expect(fromSnapshot(snapshot({ turns: turns.slice(1) })).turnsSince).toBeNull();
  });
});

describe("feed", () => {
  test("says when a card moves, and stays quiet about other edits", () => {
    let state = applyEvent(start, event(11, { type: "card.updated", card: card({ requirements: "…" }) }));
    expect(state.feed).toEqual([]);
    state = applyEvent(state, event(12, { type: "card.updated", card: card({ column: "design" }) }));
    expect(state.feed[0]).toMatchObject({ seq: 12, text: "Moved to Design", cardId: "c1" });
  });

  test("doesn't call it going back to QA when a finished card is only checked once more", () => {
    let state = applyEvent(start, event(11, { type: "card.updated", card: card({ column: "approval" }) }));
    state = applyEvent(state, event(12, { type: "card.updated", card: card({ column: "qa", merging: true }) }));
    expect(state.feed[0]).toMatchObject({ tone: "good", text: "Ready to be merged, after one more check" });
  });

  test("says once that a card needs the owner", () => {
    const needsYou = { reason: "question", text: "Which one?", messageId: "m1" } as const;
    let state = applyEvent(start, event(11, { type: "card.updated", card: card({ needsYou }) }));
    state = applyEvent(state, event(12, { type: "card.updated", card: card({ needsYou, updatedAt: 1 }) }));
    expect(state.feed.map((item) => [item.tone, item.text])).toEqual([["needs", "Which one?"]]);
  });

  test("uses the agent's bubble, and doesn't repeat a message that was marked answered", () => {
    let state = applyEvent(start, event(11, { type: "message.updated", message: message({ bubble: "Quick one!" }) }));
    state = applyEvent(state, event(12, { type: "message.updated", message: message({ answeredAt: 9 }) }));
    expect(state.feed).toHaveLength(1);
    expect(state.feed[0]).toMatchObject({ actor: "pm", to: "user", text: "asked", quote: "Quick one!" });
    expect(state.messages.m1?.answeredAt).toBe(9);
  });

  test("without a bubble, quotes the message as plain text", () => {
    const state = applyEvent(start, event(11, { type: "message.updated", message: message({ body: "**Passed.**\n\n- [x] `snake_case` works\n- --all works" }) }));
    expect(state.feed[0]?.quote).toBe("Passed. snake_case works --all works");
  });

  test("shows that work goes back to the developer, on a card and on an old card's task", () => {
    let state = applyEvent(start, event(11, { type: "task.updated", task: task({ status: "qa" }) }));
    state = applyEvent(state, event(12, { type: "task.updated", task: task({ status: "changes_requested" }) }));
    expect(state.feed[0]).toMatchObject({ tone: "bad", text: "Back to the developer: task 1, Store it" });
    state = applyEvent(state, event(13, { type: "task.updated", task: task({ id: "c1", title: "Undo", status: "qa" }) }));
    state = applyEvent(state, event(14, { type: "task.updated", task: task({ id: "c1", title: "Undo", status: "changes_requested" }) }));
    expect(state.feed[0]).toMatchObject({ tone: "bad", text: "Back to the developer: Undo" });
  });

  test("is rebuilt from history, newest first, without guessing about cards it meets halfway", () => {
    const feed = feedFromHistory([
      event(4, { type: "card.updated", card: card({ column: "design", createdAt: -90_000 }) }),
      event(5, { type: "card.updated", card: card({ column: "in_progress" }) }),
      event(6, { type: "card.updated", card: card({ id: "c2" }) }),
    ]);
    expect(feed.map((item) => item.text)).toEqual(["added a card", "Moved to In progress"]);
  });
});

describe("applyReply", () => {
  test("never puts an older card over a newer one", () => {
    const state = applyEvent(start, event(11, { type: "card.updated", card: card({ column: "design", updatedAt: 9 }) }));
    expect(applyReply(state, { type: "card.updated", card: card({ updatedAt: 5 }) })).toBe(state);
  });

  test("keeps what an agent is doing and leaves lastSeq alone", () => {
    const activity = { state: "typing", detail: null, cardId: null, taskId: null, since: 5 } as const;
    const state = applyEvent(start, event(11, { type: "agent.activity", agentId: "pm", activity }));
    const after = applyReply(state, { type: "agent.updated", agent: agent({ name: "Maud" }) });
    expect(after.agents.pm).toMatchObject({ name: "Maud", activity });
    expect(after.lastSeq).toBe(11);
  });
});

test("a finished card never needs the owner", () => {
  const needsYou = { reason: "failed", text: "", messageId: null } as const;
  expect(needsOwner(card({ needsYou }))).toBe(true);
  expect(needsOwner(card({ needsYou, column: "cancelled" }))).toBe(false);
});
