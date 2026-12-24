// How the basement looks on Discord: work orders with their buttons. Names of files and programs
// come from the Mac and could say anything, so they are only shown as what they are: exact things
// in a code block, and the rest without Markdown.
import type { OrderItem, WorkOrder } from "../../shared/basement.ts";
import { TIERS } from "../../web/lib/basement-text.ts";
import { clean } from "../basement/policy/index.ts";
import type { Button } from "./api.ts";

/** Room for the exact things, so that a card with everything else fits in one message. */
const MAX_THINGS = 900;

const cut = (text: string, max: number) => (text.length > max ? `${text.slice(0, max - 1).replace(/\\$/, "")}…` : text);
/** On one line, with nothing in it that Discord would format. */
export const quoted = (text: string, max: number) => cut(clean(text, max).replace(/[\\*_~`|<>[\]#]/g, "\\$&").replace(/^([-+])/, "\\$1"), max);
const exact = (text: string) => clean(text, 2000).replaceAll("`", "'");
/** Discord writes it out, such as "5 minutes ago". */
export const since = (at: number) => `<t:${Math.floor(at / 1000)}:R>`;

/** What the buttons of the basement ask for. */
export type Press = "approve" | "deny" | "always" | "rule" | "leave" | "resume" | "stay";
const MINE = "basement";
export const pressId = (what: Press, order?: Pick<WorkOrder, "id" | "rev">) => [MINE, what, ...(order ? [order.id, order.rev] : [])].join(":");
export function readPress(id: string): { what: Press; order: string; rev: number } | null {
  const [mine, what, order = "", rev] = id.split(":");
  return mine === MINE ? { what: what as Press, order, rev: Number(rev) } : null;
}

const MARKS: Partial<Record<NonNullable<OrderItem["state"]>, string>> = { running: "… ", done: "✓ ", failed: "✗ ", denied: "– ", expired: "– ", cancelled: "– " };

/** What is on an order, as far as it fits, and how many things don't. */
function things({ items }: WorkOrder): { text: string; left: number } {
  const lines: string[] = [];
  let [room, shown] = [MAX_THINGS, 0];
  for (const { text, detail, state, result } of items) {
    const own = [`${shown + 1}. ${MARKS[state ?? "pending"] ?? ""}${exact(text)}`, ...detail.split("\n").map((line) => `   ${exact(line)}`), ...(result ? [`   → ${exact(result)}`] : [])];
    const length = own.join("\n").length + 1;
    if (length > room) {
      if (!shown) lines.push(cut(own.join("\n"), room));
      break;
    }
    lines.push(...own);
    room -= length;
    shown++;
  }
  return { text: lines.join("\n"), left: items.length - shown };
}

/** Why an order can't be approved on Discord, or null. The policy has the last word when it's answered. */
export function onlyInRoom(order: WorkOrder): string | null {
  if (order.admin) return "It needs your admin password, which is never typed on Discord.";
  if (order.localOnly) return "It can only be approved there.";
  // Nobody should say yes to what they can't see.
  return things(order).left && order.tier !== "T1" && order.tier !== "T0" ? "Not all of it fits here." : null;
}
export const canAlways = (order: WorkOrder) => onlyInRoom(order) === null && order.items.length === 1 && order.items[0]!.canAlways === true;

const WHERE = { discord: " on Discord", basement: " in the basement" } as Record<string, string>;
const HOW: Record<Exclude<WorkOrder["state"], "pending">, (where: string) => string> = {
  approved: (where) => `Approved${where}. It's about to start.`,
  running: (where) => `Approved${where}. It's under way.`,
  done: (where) => `Done. Approved${where}.`,
  failed: (where) => `Approved${where}, but it didn't work.`,
  denied: (where) => `Denied${where}.`,
  expired: () => "Expired, because nobody answered in time.",
  cancelled: () => "Taken back.",
};

/** Where the basement is on the website: with a button if it can be opened from everywhere. */
export type Door = { button: Button } | { words: string };

export function orderCard(order: WorkOrder, { door, wrong }: { door: Door; wrong: number }): { content: string; buttons: Button[] } {
  const title = `**${quoted(order.title, 250)}**`;
  const { text, left } = things(order);
  const block = `\`\`\`\n${text}\n\`\`\`${left ? `\n-# ${left} more in the basement` : ""}`;
  if (order.state !== "pending") return { content: [title, HOW[order.state](WHERE[order.answeredBy ?? ""] ?? ""), block].join("\n"), buttons: [] };

  const elsewhere = onlyInRoom(order);
  const content = [
    `Work order: ${title}`,
    order.why && quoted(order.why, 400),
    block,
    `${TIERS[order.tier]}. Expires ${since(order.expiresAt)}.`,
    order.undo && `-# ${quoted(order.undo, 150)}`,
    elsewhere && `Approve in the basement${"words" in door ? `, ${door.words}` : ""}. ${elsewhere}`,
    wrong > 0 && `A wrong admin password was typed in the basement (${wrong}/3).`,
  ].filter(Boolean).join("\n");
  const deny: Button = { id: pressId("deny", order), label: "Deny", look: "bad" };
  if (elsewhere) return { content, buttons: ["button" in door ? door.button : [], deny].flat() };
  return {
    content,
    buttons: [{ id: pressId("approve", order), label: "Approve", look: "good" }, deny, ...(canAlways(order) ? [{ id: pressId("always", order), label: "Always allow…", look: "plain" } as const] : [])],
  };
}

/** Said to whoever presses a button of an order that was answered. */
export const answered = (order: WorkOrder) => (order.state === "expired" ? "This work order has expired. Ask again if you still want it." : HOW[order.state as "done"](WHERE[order.answeredBy ?? ""] ?? ""));
