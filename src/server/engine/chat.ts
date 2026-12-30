// The owner talking with the Project Manager, about a card or about anything else. The PM can act on
// what the owner says, such as adding a card. It isn't a job: it has to work without a card, and the
// owner shouldn't wait until the team is done. So it runs beside whatever the PM is doing, also
// while the company is paused.
// What still has to be answered lives in the store until it has been.
import { z } from "zod";
import type { Card, Company, Message, Worker } from "../../shared/types.ts";
import type { OfficeTool, RunResult } from "../runner/types.ts";
import { startAside } from "./aside.ts";
import { type Engine, newMessage, type Run } from "./index.ts";
import { CHAT_LIMITS } from "./limits.ts";
import { cap, chatPrompt, ROLE_NAMES, systemPrompt } from "./prompts.ts";
import { verdictText } from "./report.ts";
import { bubble, checkRun, STOP, text, toolMaker } from "./tools.ts";

/** What the owner said to the PM that has no answer yet. */
interface Unanswered {
  messageIds: string[];
  /** Turns that ended without an answer. */
  failures: number;
  notBefore: number;
  /** What earlier turns already did about these messages, so that it isn't done twice. */
  done: string[];
}

const keyOf = (companyId: string) => `chat:${companyId}`;
const unanswered = (engine: Engine, companyId: string) => engine.store.get<Unanswered>(keyOf(companyId));

/** Puts down what the owner says to the PM, and has them answer it. */
export function say(engine: Engine, companyId: string, cardId: string | null, body: string): Message {
  const { store } = engine;
  return store.tx(() => {
    const message = newMessage({ companyId, cardId, from: "user", to: engine.byRole(companyId, "pm").id, kind: "chat", body });
    const { messageIds, ...rest } = unanswered(engine, companyId) ?? { messageIds: [], failures: 0, notBefore: 0, done: [] };
    store.set(keyOf(companyId), { ...rest, messageIds: [...messageIds, message.id] });
    store.putMessage(message);
    return message;
  });
}

/** When the PM may answer the owner, or null if there is nothing to answer or they are already at it. */
export function chatDue(engine: Engine, { id }: Company): number | null {
  const waiting = unanswered(engine, id);
  return waiting?.messageIds.length && !engine.running.has(keyOf(id)) ? waiting.notBefore : null;
}

export function startChat(engine: Engine, company: Company) {
  const { store } = engine;
  const pm = engine.byRole(company.id, "pm");
  const { messageIds, done } = unanswered(engine, company.id)!;
  const all = messageIds.map((id) => store.message(id)!);
  // Everything about the same thing gets one answer.
  const messages = all.filter(({ cardId }) => cardId === all[0]!.cardId);
  const { cardId } = messages[0]!;
  const card = cardId ? engine.card(cardId) : null;
  startAside(
    engine,
    company,
    // Unfinished work is only on the card's branch.
    { key: keyOf(company.id), agentId: pm.id, job: "chat", folder: "chat", limits: CHAT_LIMITS, cardId, branch: card?.branch, beside: true },
    async (run) => {
      const team = store.agents(company.id);
      return {
        role: pm.role,
        model: pm.model,
        effort: pm.effort,
        systemPrompt: systemPrompt(pm, company, team, CHAT_LIMITS.access),
        // The whole state every time instead of an old session, whose picture of the work would be out of date.
        prompt: chatPrompt({
          company, team, messages, card, done,
          todayUsd: engine.todayUsd(company.id),
          cards: store.cards(company.id),
          earlier: store.talk(company.id, cardId, pm.id, 24).filter((message) => !messages.some(({ id }) => id === message.id)),
        }),
        resumeSessionId: null,
        tools: chatTools(engine, run, company.id, messages),
        onSession: () => {},
      };
    },
    (result) => endTurn(engine, pm, messages, result),
  );
}

/** Stores the answer, unless the messages have been answered already. Call inside a transaction. */
function answer(engine: Engine, messages: Message[], body: string, line: string | null, from?: "system") {
  const { store } = engine;
  const last = messages.at(-1)!;
  const { companyId } = last;
  const waiting = unanswered(engine, companyId);
  if (!waiting?.messageIds.includes(last.id)) return;
  const messageIds = waiting.messageIds.filter((id) => !messages.some((message) => message.id === id));
  store.set(keyOf(companyId), messageIds.length ? { messageIds, failures: 0, notBefore: 0, done: [] } : null);
  store.putMessage(newMessage({ companyId, cardId: last.cardId, from: from ?? last.to, to: "user", kind: "answer", replyTo: last.id, body, bubble: line }));
}

function endTurn(engine: Engine, { id, name, companyId }: Worker, messages: Message[], result: RunResult) {
  const { store } = engine;
  const waiting = unanswered(engine, companyId);
  if (!waiting?.messageIds.includes(messages[0]!.id) || result.outcome === "rate_limited") return;
  // They said it instead of calling reply.
  if (result.outcome === "completed" && result.finalText?.trim()) return answer(engine, messages, result.finalText.trim(), null);
  if (waiting.failures < 1) {
    const broke = result.outcome === "error" || result.outcome === "aborted";
    store.set(keyOf(companyId), { ...waiting, failures: 1, notBefore: broke ? Date.now() + engine.retryDelayMs : 0 });
    return;
  }
  const why = { completed: "The turn ended twice without an answer.", max_turns: "It took more steps than allowed.", budget: "It reached the cost limit for one answer.", aborted: "The agent stopped responding." }[result.outcome as string];
  const did = waiting.done.length ? `\n\nWhat was done before that:\n\n${waiting.done.map((line) => `- ${line}`).join("\n")}` : "";
  answer(engine, messages, `${name} couldn't answer. ${why ?? cap(result.error ?? "Something went wrong.", 1000)} Write again to have another try.${did}`, null, "system");
  engine.log({ companyId, cardId: messages[0]!.cardId ?? undefined, agentId: id }, `${name} couldn't answer the owner: ${why ?? result.error}`, "error");
}

// ---- What the PM can do

function chatTools(engine: Engine, run: Run, companyId: string, messages: Message[]): OfficeTool[] {
  const { store } = engine;
  const number = z.number().int().positive().describe("The card's number.");

  const tool = toolMaker(run, () => {
    checkRun(engine, run);
    if (!unanswered(engine, companyId)?.messageIds.includes(messages[0]!.id)) throw new Error("You've already replied. End your turn now.");
  });
  const cardBy = (wanted: number): Card => {
    const card = store.cards(companyId).find((other) => other.number === wanted);
    if (!card) throw new Error(`There is no card ${wanted}.`);
    return card;
  };
  /** Remembers what was done, for a turn that has to start again. */
  const did = (what: string) => {
    const waiting = unanswered(engine, companyId);
    if (waiting) store.set(keyOf(companyId), { ...waiting, done: [...waiting.done, what] });
    return `${what} Tell the owner in your reply.`;
  };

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
      async (input) => {
        const card = await engine.requestChanges(cardBy(input.card).id, input.changes);
        return store.tx(() => did(`Sent card ${card.number} back with the changes.`));
      },
    ),

    tool("retry_card", "Has the team try again on a card where something failed.", { card: number }, (input) =>
      store.tx(() => {
        const card = engine.retry(cardBy(input.card).id);
        return did(`Started card ${card.number} again.`);
      }),
    ),

    tool(
      "cancel_card",
      "Stops a card for good and throws its unfinished work away. What is already merged stays. Only when the owner clearly asks for that.",
      { card: number },
      async (input) => {
        const card = await engine.cancel(cardBy(input.card).id);
        return store.tx(() => did(card.column === "cancelled" ? `Cancelled card ${card.number}.` : `Stopped the fix on card ${card.number}. The card itself is merged, but not live.`));
      },
    ),

    tool(
      "reply",
      "Sends your answer to the owner. Ends the job.",
      { message: text(20_000).describe("Written like a chat message. Light Markdown."), bubble },
      (input) => {
        store.tx(() => answer(engine, messages, input.message, input.bubble));
        setTimeout(() => run.abort.abort(), engine.graceMs).unref();
        return `Your answer has been sent. ${STOP}`;
      },
    ),
  ];
}
