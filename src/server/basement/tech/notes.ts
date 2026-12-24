// The tools for what lasts: notices to the owner, the notebook, and ideas for rules.
import { z } from "zod";
import type { NoteEntry } from "../../../shared/basement.ts";
import type { OfficeTool } from "../../runner/types.ts";
import { reason, type Tool, type Turn } from "./kit.ts";
import { MAX_NOTES, MAX_NOTICES, MAX_RULES } from "./limits.ts";

const noteFor = ({ id, by, reviewed, at, text }: NoteEntry) => ({
  id, by, at: new Date(at).toISOString(),
  // His own could have been put into his mouth by something he read.
  ...(by === "you" ? { by: "owner", text } : { reviewed, untrusted: { text } }),
});

export function notingTools(tool: Tool, turn: Turn): OfficeTool[] {
  const { acting } = turn.basement;
  let notices = 0, notes = 0;

  return [
    tool("notify_user", "Puts a notice on the owner's wall; a `warn` goes to Discord too. Only for what they should see outside this conversation. Your answer reaches them anyway.",
      { text: z.string().trim().min(3).max(500), severity: z.enum(["info", "warn"]).default("info") },
      { doing: "Writing a notice", quiet: true },
      ({ text, severity }) => {
        if (notices >= MAX_NOTICES) throw new Error(`${MAX_NOTICES} notices in one turn are enough. Say the rest in your answer.`);
        notices++;
        acting.records.notice(severity, text);
        turn.did(`Sent a notice: ${text}`);
        return { said: text, data: { sent: true }, decision: "allowed" };
      }),

    tool("memory_read", "The notebook: lasting facts about this Mac and what the owner wants. The owner's entries come first, and count more than yours.",
      { find: z.string().trim().max(100).default(""), limit: z.number().int().min(1).max(50).default(20) },
      { doing: "Reading the notebook", paged: true },
      ({ find, limit }) => {
        const found = acting.notebook.read({ q: find, limit });
        return { said: `${found.length} ${found.length === 1 ? "entry" : "entries"}`, data: {}, list: { name: "entries", items: found.map(noteFor) } };
      }),

    tool("memory_write", "Writes in the notebook, only what is likely to matter again, such as \"Docker is needed on weekdays\". You can change and remove only your own entries.",
      { op: z.enum(["add", "update", "remove"]), id: z.string().max(64).optional().describe("For update and remove."), text: z.string().max(2000).optional().describe("For add and update. Up to 600 characters.") },
      { doing: "Writing in the notebook" },
      ({ op, id, text }) => {
        if (notes >= MAX_NOTES) throw new Error(`${MAX_NOTES} changes to the notebook in one turn are enough.`);
        if (op !== "add" && !id) throw new Error("Say which entry, with its id.");
        if (op !== "remove" && !text) throw new Error("Say what to write.");
        notes++;
        if (op === "remove") {
          acting.notebook.remove(id!, "tech");
          return { said: "Took an entry out", data: { removed: id }, decision: "allowed" };
        }
        if (op === "update") return { said: `Changed: ${text}`, data: noteFor(acting.notebook.change(id!, { text: text! }, "tech")), decision: "allowed" };
        const { entry, added } = acting.notebook.add(text!, "tech");
        return { said: added ? `Wrote: ${text}` : "It was in there already", data: { ...noteFor(entry), added }, decision: "allowed" };
      }),

    tool("rule_propose", "Suggests a rule, so that the owner needn't be asked each time. Only after they approved the same kind of action at least twice. It does nothing until they accept it in the basement.",
      {
        rationale: reason,
        evidence: z.array(z.string().max(64)).min(2).max(10).describe("The ids of work orders with this action that the owner approved. See approval_status."),
        rule: z.strictObject({
          effect: z.enum(["auto", "ask", "deny"]), action: z.string().max(64),
          match: z.record(z.string(), z.unknown()).describe("What its input has to be, by name, each with one of eq, in, prefix, lte, gte: {\"bundleId\": {\"eq\": \"com.spotify.client\"}}. `bytes` is what the action would remove. An auto rule says exactly what."),
          when: z.record(z.string(), z.unknown()).optional().describe("Conditions, such as {\"idleHours\": 8}, {\"timeWindow\": {\"from\": \"22:00\", \"to\": \"06:00\"}} or {\"all\": […]}."),
          maxPerDay: z.number().int().optional(),
        }),
      },
      { doing: "Writing down an idea for a rule", quiet: true },
      ({ evidence, rule }) => {
        if (acting.rules.all().filter(({ proposed, madeVia }) => proposed && madeVia === "tech").length >= MAX_RULES) throw new Error(`${MAX_RULES} of your rules already wait for the owner.`);
        const approved = [...new Set(evidence)].filter((id) => {
          const { answeredBy, items } = acting.order(id);
          return (answeredBy === "basement" || answeredBy === "discord") && items.some(({ action, state }) => action === rule.action && (state === "done" || state === "failed"));
        });
        if (approved.length < 2) throw new Error("The owner has to have approved this kind of action at least twice, and these work orders don't show that.");
        const made = acting.rules.propose(rule);
        turn.did(`Proposed a rule: ${made.text}`);
        return { said: `Proposed: ${made.text}`, data: { rule: made.id, status: "waits_for_owner", where: "basement", untrusted: { text: made.text } }, decision: "allowed" };
      }),
  ];
}
