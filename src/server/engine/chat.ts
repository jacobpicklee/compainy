// The owner talking with the Project Manager, about a card or about anything else. The PM
// can act on what the owner says, such as adding a card. It isn't a job: it has to work
// without a card, and the owner shouldn't wait until the team is done. So it runs beside
// whatever the PM is doing, also while the company is paused.
// What still has to be answered lives in the store until it has been.
import { join } from "node:path";
import { z } from "zod";
import type { Agent, Card, Company, Message } from "../../shared/types.ts";
import type { OfficeTool, RunResult } from "../runner/types.ts";
import { type Engine, failedTurn, newMessage, type Run } from "./index.ts";
import { CHAT_LIMITS } from "./limits.ts";
import { cap, chatPrompt, systemPrompt } from "./prompts.ts";

/** What the owner said that has no answer yet. */
interface Unanswered {
  messageIds: string[];
  /** Turns that ended without an answer. */
  failures: number;
  notBefore: number;
  /** What earlier turns already did about these messages, so that it isn't done twice. */
  done: string[];
}

const PREFIX = "chat:";
const keyOf = (companyId: string) => `${PREFIX}${companyId}`;
const unanswered = (engine: Engine, companyId: string) => engine.store.get<Unanswered>(keyOf(companyId));

/** Puts down what the owner says to the PM, and has the PM answer it. */
export function say(engine: Engine, companyId: string, cardId: string | null, body: string): Message {
  const { store } = engine;
  return store.tx(() => {
    engine.company(companyId);
    const pm = engine.byRole(companyId, "pm");
    const message = newMessage({ companyId, cardId, from: "user", to: pm.id, kind: "chat", body });
    const { messageIds, ...rest } = unanswered(engine, companyId) ?? { messageIds: [], failures: 0, notBefore: 0, done: [] };
    store.set(keyOf(companyId), { ...rest, messageIds: [...messageIds, message.id] });
    store.putMessage(message);
    return message;
  });
}

/** When the PM may answer the owner, or null if there is nothing to answer or they are already at it. */
export function chatDue(engine: Engine, companyId: string): number | null {
  const waiting = unanswered(engine, companyId);
  return waiting?.messageIds.length && !engine.running.has(keyOf(companyId)) ? waiting.notBefore : null;
}

export function startChat(engine: Engine, company: Company) {
  const { store } = engine;
  const waiting = unanswered(engine, company.id)!;
  const all = waiting.messageIds.map((id) => store.message(id)!);
  // Everything about the same thing gets one answer.
  const messages = all.filter(({ cardId }) => cardId === all[0]!.cardId);
  const { cardId } = messages[0]!;
  const pm = engine.byRole(company.id, "pm");
  const turnId = crypto.randomUUID();
  const run: Run = {
    jobId: keyOf(company.id),
    agentId: keyOf(company.id),
    // Cancelling the card stops the runs that work on it, and this one may be what cancels it.
    cardId: "",
    turnId,
    beside: true,
    cwd: folderOf(engine, company.id),
    abort: new AbortController(),
    lastSign: Date.now(),
    done: Promise.resolve(),
  };
  engine.running.set(run.jobId, run);
  try {
    store.tx(() => {
      store.putTurn({
        id: turnId, companyId: company.id, agentId: pm.id, cardId, taskId: null, job: "chat",
        startedAt: Date.now(), endedAt: null, outcome: null, error: null, usage: null,
      });
      if (!engine.isBusy(pm.id)) store.setActivity(pm.id, { state: "thinking", detail: null, cardId, taskId: null });
    });
  } catch (error) {
    engine.running.delete(run.jobId);
    throw error;
  }
  run.done = work(engine, run, company, pm, messages, waiting.done)
    .catch((error) => console.error("Talking with the owner went wrong:", error))
    .finally(() => {
      engine.running.delete(run.jobId);
      if (engine.isStopped) return;
      if (!engine.isBusy(pm.id)) engine.rest(pm.id);
      engine.poke();
    });
}

async function work(engine: Engine, run: Run, company: Company, pm: Agent, messages: Message[], done: string[]) {
  const result = await runTurn(engine, run, company, pm, messages, done).catch(failedTurn);
  if (engine.isStopped) return;
  endTurn(engine, run, pm, messages, result);
  const repo = engine.repo(company.id);
  await repo.lock(() => repo.removeWorktree(run.cwd!));
  await repo.emptyTrash();
}

async function runTurn(engine: Engine, run: Run, company: Company, pm: Agent, messages: Message[], done: string[]): Promise<RunResult> {
  const { store } = engine;
  const { cardId } = messages[0]!;
  const card = cardId ? engine.card(cardId) : null;
  const repo = engine.repo(company.id);
  await repo.lock(async () => {
    // Unfinished work is only on the card's branch.
    const branch = card?.branch && (await repo.branchExists(card.branch)) ? card.branch : company.defaultBranch;
    await repo.ensureWorktree(run.cwd!, null, branch, true);
  });
  if (engine.isStopped || run.abort.signal.aborted) throw new Error("The turn was stopped before it began.");

  const team = store.agents(company.id);
  return engine.runAgent(run, company, CHAT_LIMITS, {
    role: pm.role,
    model: pm.model,
    effort: pm.effort,
    systemPrompt: systemPrompt(pm, company, team, CHAT_LIMITS.access),
    // The whole state every time instead of an old session, whose picture of the work would be out of date.
    prompt: chatPrompt({
      company, team, messages, card, done,
      todayUsd: engine.todayUsd(company.id),
      cards: store.cards(company.id),
      tasks: store.companyTasks(company.id),
      earlier: store.talk(company.id, cardId, pm.id, 24).filter((message) => !messages.some(({ id }) => id === message.id)),
    }),
    cwd: run.cwd!,
    resumeSessionId: null,
    tools: chatTools(engine, run, company, pm, messages),
    onSession: () => {},
    onActivity: (state, detail) => {
      if (engine.isStopped || engine.running.get(run.jobId) !== run || engine.isBusy(pm.id)) return;
      store.setActivity(pm.id, { state, detail: detail && cap(detail, 200), cardId, taskId: null });
    },
  });
}

/** Stores the answer, unless the messages have been answered already. Call inside a transaction. */
function answer(engine: Engine, from: string, messages: Message[], body: string, bubble: string | null): boolean {
  const { store } = engine;
  const last = messages.at(-1)!;
  const waiting = unanswered(engine, last.companyId);
  if (!waiting?.messageIds.includes(last.id)) return false;
  const messageIds = waiting.messageIds.filter((id) => !messages.some((message) => message.id === id));
  store.set(keyOf(last.companyId), messageIds.length ? { messageIds, failures: 0, notBefore: 0, done: [] } : null);
  store.putMessage(newMessage({ companyId: last.companyId, cardId: last.cardId, from, to: "user", kind: "answer", replyTo: last.id, body, bubble }));
  return true;
}

function endTurn(engine: Engine, run: Run, pm: Agent, messages: Message[], result: RunResult) {
  const { store } = engine;
  store.tx(() => {
    engine.recordTurn(run, result);
    const waiting = unanswered(engine, pm.companyId);
    if (!waiting?.messageIds.includes(messages[0]!.id) || result.outcome === "rate_limited") return;
    // They said it instead of calling reply.
    if (result.outcome === "completed" && result.finalText?.trim()) {
      answer(engine, pm.id, messages, result.finalText.trim(), null);
      return;
    }
    if (waiting.failures < 1) {
      const broke = result.outcome === "error" || result.outcome === "aborted";
      store.set(keyOf(pm.companyId), { ...waiting, failures: 1, notBefore: broke ? Date.now() + engine.retryDelayMs : 0 });
      return;
    }
    const why = { completed: "The turn ended twice without an answer.", max_turns: "It took more steps than allowed.", budget: "It reached the cost limit for one answer.", aborted: "The agent stopped responding." }[result.outcome as string];
    const did = waiting.done.length ? `\n\nWhat was done before that:\n\n${waiting.done.map((line) => `- ${line}`).join("\n")}` : "";
    answer(engine, "system", messages, `${pm.name} couldn't answer. ${why ?? cap(result.error ?? "Something went wrong.", 1000)} Write again to have another try.${did}`, null);
    engine.log({ companyId: pm.companyId, cardId: messages[0]!.cardId ?? undefined, agentId: pm.id }, `${pm.name} couldn't answer the owner: ${why ?? result.error}`, "error");
  });
}

const folderOf = (engine: Engine, companyId: string) => join(engine.repo(companyId).worktreeRoot, "chat");

/** After a restart: a folder that was in use goes. The next answer makes a new one. */
export async function recoverChat(engine: Engine, companyId: string) {
  const repo = engine.repo(companyId);
  await repo.removeWorktree(folderOf(engine, companyId));
}

// ---- What the PM can do

function chatTools(engine: Engine, run: Run, company: Company, pm: Agent, messages: Message[]): OfficeTool[] {
  const { store } = engine;
  const text = (max: number) => z.string().trim().min(1).max(max);
  const number = z.number().int().positive().describe("The card's number.");

  const check = () => {
    if (engine.isStopped) throw new Error("The server is stopping. End your turn now; you'll carry on later.");
    if (engine.running.get(run.jobId) !== run) throw new Error("This turn is already over, so the call was ignored. End your turn now.");
    if (!unanswered(engine, company.id)?.messageIds.includes(messages[0]!.id)) throw new Error("You've already replied. End your turn now.");
  };
  const cardBy = (wanted: number): Card => {
    const card = store.cards(company.id).find((other) => other.number === wanted);
    if (!card) throw new Error(`There is no card ${wanted}.`);
    return card;
  };
  /** Remembers what was done, for a turn that has to start again. */
  const did = (what: string) => {
    const waiting = unanswered(engine, company.id);
    if (waiting) store.set(keyOf(company.id), { ...waiting, done: [...waiting.done, what] });
    return `${what} Tell the owner in your reply.`;
  };

  function tool<S extends z.ZodRawShape>(name: string, description: string, input: S, handler: (input: z.infer<z.ZodObject<S>>) => string | Promise<string>): OfficeTool {
    return {
      name,
      description,
      input,
      handler: async (raw) => {
        run.lastSign = Date.now();
        const parsed = z.object(input).safeParse(raw);
        if (!parsed.success) throw new Error(`${name} wasn't called correctly. ${z.prettifyError(parsed.error)}`);
        check();
        return handler(parsed.data);
      },
    } as OfficeTool;
  }

  return [
    tool("read_card", "Shows everything about one card: what was asked, requirements, design, tasks, report and messages.", { card: number }, ({ card }) => {
      const found = cardBy(card);
      const tasks = store.tasks(found.id).map((task) => `### Task ${task.number}: ${task.title} (${task.status.replace("_", " ")})\n\n${cap(task.summary ?? task.description, 3000)}${task.review ? `\n\nCode Reviewer: ${cap(task.review, 2000)}` : ""}${task.qaReport ? `\n\nQA: ${cap(task.qaReport, 2000)}` : ""}`);
      const names = new Map(store.agents(company.id).map(({ id, name }) => [id, name]));
      const said = store.cardMessages(found.id).slice(-12).map((message) => `${message.from === "user" ? "The owner" : (names.get(message.from) ?? "The server")} (${message.kind}): ${cap(message.body, 1500)}`);
      const parts: [string, string | null][] = [
        ["What was asked", found.body], ["Requirements", found.requirements], ["Agreed mock-up", found.mockup?.text ?? null], ["Design", found.design], ["Tasks", tasks.join("\n\n")], ["InfoSec's verdict", found.security ?? null], ["Report", found.report],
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
          const card = engine.createCard(company.id, input);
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

    tool(
      "reply",
      "Sends your answer to the owner. Ends the job.",
      { message: text(20_000).describe("Written like a chat message. Light Markdown."), bubble: text(300).describe("One short in-character line for the office, up to 100 characters.") },
      (input) => {
        store.tx(() => answer(engine, pm.id, messages, input.message, input.bubble));
        setTimeout(() => run.abort.abort(), engine.graceMs).unref();
        return 'Your answer has been sent. Stop here. Nothing you write now is read, so answer only "Done".';
      },
    ),
  ];
}
