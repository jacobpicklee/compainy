// Muse suggests what the project could have next, once a day. What becomes of an idea is for the
// owner to say. Talking with them is in chat.ts.
import { z } from "zod";
import type { Agent, Company } from "../../shared/types.ts";
import type { OfficeTool } from "../runner/types.ts";
import { stopChat } from "./chat.ts";
import { dailyDue, markDaily } from "./daily.ts";
import { type Errand, newErrand, startErrand } from "./errand.ts";
import { type Engine, newMessage } from "./index.ts";
import { IDEAS_HOUR, IDEAS_LIMITS, MAX_IDEAS, MAX_OPEN_IDEAS } from "./limits.ts";
import { ideasPrompt, systemPrompt } from "./prompts.ts";
import { bubble, text, type ToolMaker } from "./tools.ts";

const keyOf = (companyId: string) => `ideas:${companyId}`;

/** When Muse may start on today's ideas, or null if there is nothing more to do today. */
export function museDue(engine: Engine, { id }: Company): number | null {
  const key = keyOf(id);
  if (!engine.hired(id, "muse") || engine.running.has(key)) return null;
  // A second try is only for the same day.
  return dailyDue(engine, key, IDEAS_HOUR) ?? engine.store.get<Errand>(key)?.notBefore ?? null;
}

export function startMuse(engine: Engine, company: Company) {
  const { store } = engine;
  const key = keyOf(company.id);
  const muse = engine.hired(company.id, "muse")!;
  if (dailyDue(engine, key, IDEAS_HOUR) !== null) {
    const open = store.ideas(company.id, 0).length;
    store.tx(() => {
      markDaily(engine, key);
      store.set(key, open < MAX_OPEN_IDEAS ? newErrand() : null);
    });
    if (open >= MAX_OPEN_IDEAS) return;
  }
  startErrand(engine, company, {
    key,
    agentId: muse.id,
    job: "ideas",
    folder: "ideas",
    limits: IDEAS_LIMITS,
    who: muse.name,
    what: "any ideas",
    request: async (tool, finish, { cwd }) => ({
      role: muse.role,
      model: muse.model,
      effort: muse.effort,
      systemPrompt: systemPrompt(muse, company, store.agents(company.id), IDEAS_LIMITS.access),
      prompt: ideasPrompt(store.cards(company.id), store.ideas(company.id, 200), await engine.repoInstructions(cwd!)),
      tools: [suggestIdeas(engine, muse, tool, 0, finish)],
    }),
    carryOn: "Carry on from where you were, and finish by calling suggest_ideas.",
    failed: (problem) => engine.log({ companyId: company.id, agentId: muse.id }, `There are no new ideas today. ${problem}`, "error"),
  });
}

/** Stops what Muse is doing, when they are let go. Call inside a transaction. */
export function dismissMuse(engine: Engine, muse: Agent) {
  const key = keyOf(muse.companyId);
  engine.store.set(key, null);
  engine.running.get(key)?.abort.abort();
  stopChat(engine, muse);
}

/** `after` is told what was suggested, and says how Muse goes on. */
export function suggestIdeas(engine: Engine, muse: Agent, tool: ToolMaker, min: number, after: (what: string) => string): OfficeTool {
  const { store } = engine;
  const { companyId } = muse;
  const idea = z.object({
    title: text(200).describe("Short."),
    // Has to fit in one message on Discord.
    body: text(1500).describe("Two to five sentences: what it is, why it fits, and what someone would see. Markdown."),
  });
  return tool(
    "suggest_ideas",
    `Shows the owner new ideas for the project, at most ${MAX_IDEAS}.${min ? "" : " The list may be empty if nothing is good enough. Ends the job."}`,
    { ideas: z.array(idea).min(min).max(MAX_IDEAS), bubble },
    (input) =>
      store.tx(() => {
        const first = store.lastIdeaNumber(companyId) + 1;
        const now = Date.now();
        for (const [i, { title, body }] of input.ideas.entries()) {
          store.putIdea({ id: crypto.randomUUID(), companyId, number: first + i, title, body, status: "open", reason: null, cardId: null, createdAt: now, updatedAt: now });
        }
        const list = input.ideas.map(({ title }, i) => `idea ${first + i}, "${title}"`).join("; ");
        if (list) store.putMessage(newMessage({ companyId, cardId: null, from: muse.id, to: "user", kind: "report", body: `New: ${list}.`, bubble: input.bubble }));
        return after(list ? `Suggested ${list}.` : "No ideas today.");
      }),
  );
}
