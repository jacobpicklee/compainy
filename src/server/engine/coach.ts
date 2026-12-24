// The Coach reads why work was sent back, once a week, tells the owner how the week went, and
// suggests at most one change to the project that keeps a mistake from happening again. A
// suggestion is an idea like Muse's, and what becomes of it is for the owner to say.
import type { Agent, Company, Message, Verdict } from "../../shared/types.ts";
import type { OfficeTool } from "../runner/types.ts";
import { markWeekly, weeklyDue } from "./daily.ts";
import { dropErrand, type Errand, newErrand, startErrand } from "./errand.ts";
import { type Engine, newMessage } from "./index.ts";
import { COACHING_DAYS, COACHING_HOUR, COACHING_LIMITS, MAX_COACHING_MATERIAL } from "./limits.ts";
import { addIdea, ideaInput, isMuses } from "./muse.ts";
import { cap, coachingPrompt, dayOf, ROLE_NAMES, systemPrompt } from "./prompts.ts";
import { verdictText } from "./report.ts";
import { bubble, text, type ToolMaker } from "./tools.ts";

const DAY = 24 * 3_600_000;

const keyOf = (companyId: string) => `coaching:${companyId}`;
/** When the Coach last read the cards. What came in after that is new. */
const readKey = (companyId: string) => `coached:${companyId}`;

/** When the Coach may start on this week, or null if there is nothing more to do in it. */
export function coachDue(engine: Engine, { id }: Company): number | null {
  const key = keyOf(id);
  if (!engine.hired(id, "coach") || engine.running.has(key)) return null;
  // A second try is only for the same week.
  return weeklyDue(engine, key, COACHING_HOUR) ?? engine.store.get<Errand>(key)?.notBefore ?? null;
}

export function startCoach(engine: Engine, company: Company) {
  const { store } = engine;
  const key = keyOf(company.id);
  const coach = engine.hired(company.id, "coach")!;
  if (weeklyDue(engine, key, COACHING_HOUR) !== null) {
    const isWorthIt = store.ideas(company.id, 0).every(isMuses) && hasNews(engine, company.id);
    store.tx(() => {
      markWeekly(engine, key);
      store.set(key, isWorthIt ? newErrand() : null);
    });
    if (!isWorthIt) return;
  }
  startErrand(engine, company, {
    key,
    agentId: coach.id,
    job: "coaching",
    folder: "coaching",
    limits: COACHING_LIMITS,
    who: coach.name,
    what: "a word on the week",
    request: async (tool, finish, { cwd }) => {
      const readAt = Date.now();
      const suggestions = store.ideas(company.id, 200).filter((idea) => !isMuses(idea));
      return {
        role: coach.role,
        model: coach.model,
        effort: coach.effort,
        systemPrompt: systemPrompt(coach, company, store.agents(company.id), COACHING_LIMITS.access),
        prompt: coachingPrompt(sentBack(engine, company.id), store.cards(company.id), suggestions, await engine.repoInstructions(cwd!)),
        tools: [
          submitCoaching(engine, coach, tool, () => {
            store.set(readKey(company.id), readAt);
            return finish();
          }),
        ],
      };
    },
    carryOn: "Carry on from where you were, and finish by calling submit_coaching.",
    failed: (problem) => engine.log({ companyId: company.id, agentId: coach.id }, `There is no word on the week. ${problem}`, "error"),
  });
}

/** Stops what the Coach is doing, when they are let go. Call inside a transaction. */
export const dismissCoach = (engine: Engine, { companyId }: Agent) => dropErrand(engine, keyOf(companyId));

function submitCoaching(engine: Engine, coach: Agent, tool: ToolMaker, finish: () => string): OfficeTool {
  const { store } = engine;
  const { companyId } = coach;
  return tool(
    "submit_coaching",
    "Tells the owner how the week went, and shows them what you suggest, if anything. Ends the job.",
    {
      week: text(1000).describe("For the owner: how the week went, with numbers, in two or three plain sentences. Markdown."),
      suggestion: ideaInput("What happened, on which cards and how often, what to change, and which of those mistakes it would have caught. Markdown.")
        .optional()
        .describe("The one change that would save the most work. Leave it out if nothing has repeated."),
      bubble,
    },
    ({ week, suggestion, bubble: line }) =>
      store.tx(() => {
        store.putMessage(newMessage({ companyId, cardId: null, from: coach.id, to: "user", kind: "report", body: week, bubble: line }));
        if (suggestion) addIdea(engine, companyId, { ...suggestion, by: "coach" });
        return finish();
      }),
  );
}

// ---- What they read

interface Entry {
  kind: "reviewer" | "qa" | "infosec" | "owner" | "other";
  at: number;
  title: string;
  body: string;
}

const roleOf = (team: Agent[], id: string) => team.find((agent) => agent.id === id)?.role;

/** Something has been checked since the Coach's last time. */
function hasNews({ store }: Engine, companyId: string): boolean {
  const since = store.get<number>(readKey(companyId)) ?? 0;
  const team = store.agents(companyId);
  return store.cards(companyId).some(({ id }) =>
    store.cardMessages(id).some(({ kind, from, createdAt }) => kind === "report" && createdAt >= since && ["reviewer", "qa", "infosec"].includes(roleOf(team, from) ?? "")),
  );
}

/** What somebody found, or couldn't check. */
function entryOf(verdict: Verdict): Entry[] {
  const { role, round, findings, unchecked, at } = verdict;
  if (!findings.length && !unchecked) return [];
  const by = `Round ${round}: ${ROLE_NAMES[role]}`;
  return [{ kind: findings.length ? (role as Entry["kind"]) : "other", at, title: `${by} ${findings.length ? "sent it back" : "couldn't check everything"}`, body: verdictText(verdict) }];
}

/** What was said on a card about work that wasn't right. */
function entriesOf({ store }: Engine, cardId: string, messages: Message[], team: Agent[]): Entry[] {
  const tasks = store.tasks(cardId);
  const verdicts = tasks.flatMap(({ verdicts = [] }) => verdicts.flatMap(entryOf));
  // On old cards, QA's report doesn't say whether the work passed. Its job does, and they come in the same order.
  const results = store.cardJobs(cardId).flatMap(({ taskId, result }) => {
    const { type, passed } = (result ?? {}) as { type?: string; passed?: boolean };
    return type === "qa" ? [{ taskId, passed }] : [];
  });
  const said = messages.flatMap(({ kind, from, body, taskId, createdAt: at }): Entry[] => {
    const role = roleOf(team, from);
    if (kind === "handoff" && from === "user") return [{ kind: "owner", at, title: "The owner wanted changes", body }];
    if (kind === "report" && role === "infosec" && body.startsWith("**Has to be fixed.**")) return [{ kind: "infosec", at, title: "InfoSec sent the card back", body }];
    const task = tasks.find(({ id }) => id === taskId);
    if (!task || task.id === cardId) return [];
    const on = `Task ${task.number}, "${task.title}"`;
    if (kind === "report" && role === "reviewer" && body.startsWith("**Sent back.**")) return [{ kind: "reviewer", at, title: `${on}: the Code Reviewer sent it back`, body }];
    // A task's first handoff only gives it to a developer.
    if (kind === "handoff" && role === "architect" && !body.startsWith(`**Task ${task.number}: `)) return [{ kind: "other", at, title: `${on}: the Architect decided or rewrote it`, body }];
    if (kind === "report" && role === "qa") {
      const i = results.findIndex((result) => result.taskId === taskId);
      const passed = i >= 0 && results.splice(i, 1)[0]!.passed;
      return [passed ? { kind: "other", at, title: `${on}: passed QA`, body } : { kind: "qa", at, title: `${on}: QA sent it back`, body }];
    }
    return [];
  });
  return [...said, ...verdicts].sort((a, b) => a.at - b.at);
}

/** Why work was sent back on the cards of the last weeks, newest first, and how often. */
function sentBack(engine: Engine, companyId: string): string {
  const { store } = engine;
  const team = store.agents(companyId);
  const readAt = store.get<number>(readKey(companyId)) ?? 0;
  const mark = (at: number) => (at >= readAt ? " (new)" : "");
  const usd = store.usdByCard(companyId);
  const cards = store
    .cards(companyId)
    .map((card) => ({ card, messages: store.cardMessages(card.id) }))
    .map(({ card, messages }) => ({ card, messages, lastAt: messages.at(-1)?.createdAt ?? 0 }))
    .filter(({ lastAt }) => lastAt >= Date.now() - COACHING_DAYS * DAY)
    .sort((a, b) => b.lastAt - a.lastAt)
    .map(({ card, messages, lastAt }) => ({ card, lastAt, entries: entriesOf(engine, card.id, messages, team) }));

  const table = [
    "| Card | Last worked on | Now | Sent back by the Code Reviewer | Sent back by QA | Sent back by InfoSec | Changes the owner asked for | Cost |",
    "|---|---|---|---|---|---|---|---|",
    ...cards.map(({ card, entries, lastAt }) => {
      const count = (kind: Entry["kind"]) => entries.filter((entry) => entry.kind === kind).length;
      return `| ${card.number}${mark(lastAt)} | ${dayOf(lastAt)} | ${card.column.replace("_", " ")} | ${count("reviewer")} | ${count("qa")} | ${count("infosec")} | ${count("owner")} | $${(usd.get(card.id) ?? 0).toFixed(2)} |`;
    }),
  ].join("\n");

  let room = MAX_COACHING_MATERIAL - table.length;
  let left = 0;
  const told = cards.flatMap(({ card, entries }) => {
    const fitting = entries.toReversed().flatMap(({ at, title, body }) => {
      // Quoted, so that its headings aren't taken for ours.
      const entry = `**${dayOf(at)}${mark(at)}. ${title}**\n\n${cap(body, 6000).replace(/^/gm, "> ")}`;
      room -= entry.length;
      if (room >= 0) return [entry];
      left++;
      return [];
    });
    return fitting.length ? [`### Card ${card.number}: ${card.title}`, ...fitting.reverse()] : [];
  });
  if (left) told.push(`(The oldest ${left} are left out, because there was no more room.)`);
  return [`## The cards of the last ${COACHING_DAYS} days, newest first`, table, "## Why work was sent back, and what couldn't be checked", ...(told.length ? told : ["Nothing."])].join("\n\n");
}
