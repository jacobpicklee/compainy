// The owner talking with the Project Manager, about a card or about anything else, or with Muse
// about ideas. They can act on what the owner says, such as adding a card. It isn't a job: it has
// to work without a card, and the owner shouldn't wait until the team is done. So it runs beside
// whatever they are doing, also while the company is paused.
// What still has to be answered lives in the store until it has been.
import { z } from "zod";
import type { Agent, Card, Company, Message } from "../../shared/types.ts";
import type { OfficeTool, RunResult } from "../runner/types.ts";
import { startAside } from "./aside.ts";
import { type Engine, newMessage, type Run } from "./index.ts";
import { CHAT_LIMITS } from "./limits.ts";
import { isMuses, suggestIdeas } from "./muse.ts";
import { cap, chatPrompt, ROLE_NAMES, systemPrompt } from "./prompts.ts";
import { verdictText } from "./report.ts";
import { bubble, checkRun, STOP, text, toolMaker } from "./tools.ts";

/** What the owner said to somebody that has no answer yet. */
interface Unanswered {
  messageIds: string[];
  /** Turns that ended without an answer. */
  failures: number;
  notBefore: number;
  /** What earlier turns already did about these messages, so that it isn't done twice. */
  done: string[];
}

/** The PM's has no role in it, because they were once the only one. */
const keyOf = ({ companyId, role }: Agent) => `chat:${companyId}${role === "pm" ? "" : `:${role}`}`;
const unanswered = (engine: Engine, agent: Agent) => engine.store.get<Unanswered>(keyOf(agent));

/** Puts down what the owner says to the PM or Muse, and has them answer it. */
export function say(engine: Engine, agent: Agent, cardId: string | null, body: string): Message {
  const { store } = engine;
  return store.tx(() => {
    const message = newMessage({ companyId: agent.companyId, cardId, from: "user", to: agent.id, kind: "chat", body });
    const { messageIds, ...rest } = unanswered(engine, agent) ?? { messageIds: [], failures: 0, notBefore: 0, done: [] };
    store.set(keyOf(agent), { ...rest, messageIds: [...messageIds, message.id] });
    store.putMessage(message);
    return message;
  });
}

/** When they may answer the owner, or null if there is nothing to answer or they are already at it. */
export function chatDue(engine: Engine, agent: Agent): number | null {
  const waiting = unanswered(engine, agent);
  return waiting?.messageIds.length && !engine.running.has(keyOf(agent)) ? waiting.notBefore : null;
}

export function startChat(engine: Engine, company: Company, agent: Agent) {
  const { store } = engine;
  const { messageIds, done } = unanswered(engine, agent)!;
  const all = messageIds.map((id) => store.message(id)!);
  // Everything about the same thing gets one answer.
  const messages = all.filter(({ cardId }) => cardId === all[0]!.cardId);
  const { cardId } = messages[0]!;
  const card = cardId ? engine.card(cardId) : null;
  startAside(
    engine,
    company,
    // Unfinished work is only on the card's branch.
    { key: keyOf(agent), agentId: agent.id, job: "chat", folder: agent.role === "muse" ? "chat-muse" : "chat", limits: CHAT_LIMITS, cardId, branch: card?.branch, beside: true },
    async (run) => {
      const team = store.agents(company.id);
      return {
        role: agent.role,
        model: agent.model,
        effort: agent.effort,
        systemPrompt: systemPrompt(agent, company, team, CHAT_LIMITS.access),
        // The whole state every time instead of an old session, whose picture of the work would be out of date.
        prompt: chatPrompt({
          agent, company, team, messages, card, done,
          todayUsd: engine.todayUsd(company.id),
          cards: store.cards(company.id),
          ideas: store.ideas(company.id),
          earlier: store.talk(company.id, cardId, agent.id, 24).filter((message) => !messages.some(({ id }) => id === message.id)),
        }),
        resumeSessionId: null,
        tools: chatTools(engine, run, agent, messages),
        onSession: () => {},
      };
    },
    (result) => endTurn(engine, agent, messages, result),
  );
}

/** Stores the answer, unless the messages have been answered already. Call inside a transaction. */
function answer(engine: Engine, agent: Agent, messages: Message[], body: string, line: string | null, from = agent.id) {
  const { store } = engine;
  const last = messages.at(-1)!;
  const waiting = unanswered(engine, agent);
  if (!waiting?.messageIds.includes(last.id)) return;
  const messageIds = waiting.messageIds.filter((id) => !messages.some((message) => message.id === id));
  store.set(keyOf(agent), messageIds.length ? { messageIds, failures: 0, notBefore: 0, done: [] } : null);
  store.putMessage(newMessage({ companyId: last.companyId, cardId: last.cardId, from, to: "user", kind: "answer", replyTo: last.id, body, bubble: line }));
}

/** Tells the owner that these messages get no answer, and what was done about them. */
function giveUp(engine: Engine, agent: Agent, messages: Message[], why: string) {
  const { done } = unanswered(engine, agent)!;
  const did = done.length ? `\n\nWhat was done before that:\n\n${done.map((line) => `- ${line}`).join("\n")}` : "";
  answer(engine, agent, messages, `${agent.name} couldn't answer. ${why}${did}`, null, "system");
}

function endTurn(engine: Engine, agent: Agent, messages: Message[], result: RunResult) {
  const { store } = engine;
  const waiting = unanswered(engine, agent);
  if (!waiting?.messageIds.includes(messages[0]!.id) || result.outcome === "rate_limited") return;
  // They said it instead of calling reply.
  if (result.outcome === "completed" && result.finalText?.trim()) return answer(engine, agent, messages, result.finalText.trim(), null);
  if (waiting.failures < 1) {
    const broke = result.outcome === "error" || result.outcome === "aborted";
    store.set(keyOf(agent), { ...waiting, failures: 1, notBefore: broke ? Date.now() + engine.retryDelayMs : 0 });
    return;
  }
  const why = { completed: "The turn ended twice without an answer.", max_turns: "It took more steps than allowed.", budget: "It reached the cost limit for one answer.", aborted: "The agent stopped responding." }[result.outcome as string];
  giveUp(engine, agent, messages, `${why ?? cap(result.error ?? "Something went wrong.", 1000)} Write again to have another try.`);
  engine.log({ companyId: agent.companyId, cardId: messages[0]!.cardId ?? undefined, agentId: agent.id }, `${agent.name} couldn't answer the owner: ${why ?? result.error}`, "error");
}

/** For Muse, who is let go. Nothing said to them is about a card, so one answer does for all of it. Call inside a transaction. */
export function stopChat(engine: Engine, agent: Agent) {
  const waiting = unanswered(engine, agent);
  if (waiting) giveUp(engine, agent, waiting.messageIds.map((id) => engine.store.message(id)!), "They don't work here any more.");
  engine.running.get(keyOf(agent))?.abort.abort();
}

// ---- What they can do

function chatTools(engine: Engine, run: Run, agent: Agent, messages: Message[]): OfficeTool[] {
  const { store } = engine;
  const { companyId } = agent;
  const number = z.number().int().positive().describe("The card's number.");

  const tool = toolMaker(run, () => {
    checkRun(engine, run);
    if (!unanswered(engine, agent)?.messageIds.includes(messages[0]!.id)) throw new Error("You've already replied. End your turn now.");
  });
  const cardBy = (wanted: number): Card => {
    const card = store.cards(companyId).find((other) => other.number === wanted);
    if (!card) throw new Error(`There is no card ${wanted}.`);
    return card;
  };
  /** Remembers what was done, for a turn that has to start again. */
  const did = (what: string) => {
    const waiting = unanswered(engine, agent);
    if (waiting) store.set(keyOf(agent), { ...waiting, done: [...waiting.done, what] });
    return `${what} Tell the owner in your reply.`;
  };

  const forPm = () => [
    tool(
      "create_card",
      "Puts a card on the board. The team starts on it by itself, in order.",
      { title: text(200).describe("Short."), body: text(20_000).describe("What the owner wants, with every detail they gave. Markdown.") },
      (input) =>
        store.tx(() => {
          const card = engine.createCard(companyId, input);
          return did(`Added card ${card.number}, "${card.title}".`);
        }),
    ),

    tool(
      "answer_question",
      "Gives the owner's answer to whoever is waiting for it on a card, who then carries on.",
      { card: number, answer: text(20_000).describe("The owner's answer, in their words.") },
      (input) =>
        store.tx(() => {
          const card = cardBy(input.card);
          const question = card.needsYou?.messageId && store.message(card.needsYou.messageId);
          if (!question) throw new Error(`Nobody is waiting for an answer on card ${card.number}.`);
          engine.sendMessage(card.id, { to: question.from, body: input.answer, replyTo: question.id });
          return did(`Passed on the answer on card ${card.number}.`);
        }),
    ),

    tool(
      "request_changes",
      "Sends a card that waits for approval back to the team with what the owner wants changed.",
      { card: number, changes: text(20_000).describe("What has to change, with every detail the owner gave. Markdown.") },
      (input) =>
        store.tx(() => {
          const card = engine.requestChanges(cardBy(input.card).id, input.changes);
          return did(`Sent card ${card.number} back with the changes.`);
        }),
    ),

    tool("retry_card", "Has the team try again on a card where something failed.", { card: number }, (input) =>
      store.tx(() => {
        const card = engine.retry(cardBy(input.card).id);
        return did(`Started card ${card.number} again.`);
      }),
    ),

    tool(
      "cancel_card",
      "Stops a card for good and throws its unfinished work away. Only when the owner clearly asks for that.",
      { card: number },
      async (input) => {
        const card = await engine.cancel(cardBy(input.card).id);
        return store.tx(() => did(`Cancelled card ${card.number}.`));
      },
    ),
  ];

  const ideaBy = (wanted: number) => {
    const idea = store.ideaByNumber(companyId, wanted);
    if (!idea || !isMuses(idea)) throw new Error(`You have no idea ${wanted}.`);
    return idea;
  };
  const ideaNumber = z.number().int().positive().describe("The idea's number.");

  const forMuse = () => [
    suggestIdeas(engine, agent, tool, 1, did),

    tool(
      "make_card",
      "Puts an idea on the board as a card, for the team to build. Only when the owner clearly says so in their own message.",
      {
        idea: ideaNumber,
        title: text(200).optional().describe("Leave it out to keep the idea's."),
        body: text(20_000).optional().describe("The idea with the owner's remarks worked in, Markdown. Leave it out if they had none."),
      },
      ({ idea, ...changes }) =>
        store.tx(() => {
          const card = engine.makeCard(ideaBy(idea).id, changes);
          return did(`Made idea ${idea} card ${card.number}, "${card.title}".`);
        }),
    ),

    tool(
      "pass_on_idea",
      "Puts an idea aside. Only when the owner clearly says so in their own message.",
      { idea: ideaNumber, reason: text(4000).optional().describe("Why the owner doesn't want it, if they said.") },
      ({ idea, reason }) =>
        store.tx(() => {
          engine.passOnIdea(ideaBy(idea).id, reason);
          return did(`Passed on idea ${idea}.`);
        }),
    ),
  ];

  return [
    tool("read_card", "Shows everything about one card: what was asked, the work, what the checkers found, the report and messages.", { card: number }, ({ card }) => {
      const found = cardBy(card);
      const work = store.tasks(found.id).map(({ number, title, status, summary, description, review, qaReport, verdicts = [] }) =>
        [
          `### Task ${number}: ${title} (${status.replace("_", " ")})`,
          cap(summary ?? description, 3000),
          review && `Code Reviewer: ${cap(review, 2000)}`,
          qaReport && `QA: ${cap(qaReport, 2000)}`,
          ...verdicts.slice(-4).map((verdict) => `${ROLE_NAMES[verdict.role]}, round ${verdict.round}: ${cap(verdictText(verdict), 2000)}`),
        ].filter(Boolean).join("\n\n"));
      const names = new Map(store.agents(companyId).map(({ id, name }) => [id, name]));
      const said = store.cardMessages(found.id).slice(-12).map((message) => `${message.from === "user" ? "The owner" : (names.get(message.from) ?? "The server")} (${message.kind}): ${cap(message.body, 1500)}`);
      const parts: [string, string | null][] = [
        ["What was asked", found.body], ["What the Project Manager wrote", found.requirements], ["Reproducing the bug", found.reproduction ?? null], ["Agreed mock-up", found.mockup?.text ?? null], ["Design", found.design ?? null], ["The work", work.join("\n\n")], ["InfoSec's verdict", found.security ?? null], ["Report", found.report],
        ["Waiting for the owner", found.needsYou && found.needsYou.text], ["Latest messages", said.join("\n\n")],
      ];
      return [`# Card ${found.number}: ${found.title}`, `In ${found.column.replace("_", " ")}.`, ...parts.flatMap(([title, body]) => (body ? [`## ${title}\n\n${cap(body, 12_000)}`] : []))].join("\n\n");
    }),

    ...(agent.role === "muse" ? forMuse() : forPm()),

    tool(
      "reply",
      "Sends your answer to the owner. Ends the job.",
      { message: text(20_000).describe("Written like a chat message. Light Markdown."), bubble },
      (input) => {
        store.tx(() => answer(engine, agent, messages, input.message, input.bubble));
        setTimeout(() => run.abort.abort(), engine.graceMs).unref();
        return `Your answer has been sent. ${STOP}`;
      },
    ),
  ];
}
