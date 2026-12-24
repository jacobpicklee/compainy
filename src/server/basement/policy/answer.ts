// What one answer to a work order may do. It looks at where the answer came from and at the
// order as it is now. Two answers at once are the caller's matter: check and store in one go.
import type { Action, OrderState, Via } from "../../../shared/basement.ts";
import { removes } from "./catalog.ts";
import { MAX_DAY_BYTES } from "./limits.ts";
import { say, type Reason } from "./reasons.ts";
import type { Refused, State } from "./types.ts";

/** A work order, as far as an answer needs it. */
export interface OrderToAnswer {
  state: OrderState;
  rev: number;
  expiresAt: number;
  items: ItemToAnswer[];
}

export interface ItemToAnswer {
  id: string;
  action: Action;
  /** Still waits for an answer. */
  open: boolean;
  /** From its `Decision`. True for an override, too. */
  localOnly: boolean;
  /** From its `Decision`: needs the password. */
  admin: boolean;
  /** From its `Decision`. */
  canAlways: boolean;
  /** What it removes: `Found.bytes`. */
  bytes: number;
}

export interface Answer {
  answer: "approve" | "deny";
  /** The items meant; all of them when left out. */
  items?: string[];
  always?: boolean;
  rev: number;
  /** Where it came from. Only the room and Discord can answer. */
  via: Via;
  /** It came from this Mac's own browser, not over Tailscale. */
  loopback: boolean;
  /** Only the password's own endpoint says so, after sudo took it. */
  passwordOk?: boolean;
}

export type AnswerCheck =
  | { refused: Refused }
  /** The ids that are approved and denied, and the open ones that keep waiting because they can't be approved from there. */
  | { refused: null; approve: string[]; deny: string[]; waiting: string[] };

/** What the answer may do, or why not. A no works from everywhere, always; a yes has to come from the right place. */
export function checkAnswer(order: OrderToAnswer, answer: Answer, state: Pick<State, "now" | "paused" | "counts" | "localOnlyLoopback">): AnswerCheck {
  const refuse = (code: Reason, values?: Record<string, string>): { refused: Refused } => ({ refused: { code, why: say(code, values) } });
  if (answer.via !== "basement" && answer.via !== "discord") return refuse("WRONG_PLACE");
  if (order.state === "expired") return refuse("EXPIRED");
  if (order.state !== "pending") return refuse("ANSWERED", { state: order.state });
  if (answer.rev !== order.rev) return refuse("STALE_ORDER");
  if (state.now >= order.expiresAt) return refuse("EXPIRED");

  const { items: named } = answer;
  if (named?.some((id) => !order.items.some((item) => item.id === id))) return refuse("BAD_ITEM");
  // An empty list names nothing. It must not turn into "all of them".
  if (named && !named.length) return refuse("BAD_ITEM");
  const open = order.items.filter((item) => item.open && (!named || named.includes(item.id)));
  if (!open.length) return refuse("ANSWERED", { state: "nothing in it waits" });
  if (answer.answer === "deny") return { refused: null, approve: [], deny: open.map(({ id }) => id), waiting: [] };

  if (state.paused) return refuse("PAUSED_NO_YES");
  if (answer.always) {
    if (open.length > 1 || (!named && order.items.length > 1)) return refuse("ALWAYS_ONE");
    if (!open[0]!.canAlways) return refuse("ALWAYS_REFUSED");
  }

  const approve: string[] = [], waiting: string[] = [];
  let bytes = state.counts.dayBytes, first: Reason | null = null;
  for (const item of open) {
    const code = whyNot(item, bytes);
    if (!code) {
      approve.push(item.id);
      if (removes(item.action)) bytes += item.bytes;
      continue;
    }
    // Somebody who named the item gets a clear no. "All of them" means all that can be approved from there.
    if (named) return refuse(code);
    first ??= code;
    waiting.push(item.id);
  }
  return approve.length ? { refused: null, approve, deny: [], waiting } : refuse(first!);

  function whyNot(item: ItemToAnswer, removed: number): Reason | null {
    const inRoom = answer.via === "basement";
    if (item.localOnly || item.admin) {
      if (!inRoom) return "WRONG_PLACE";
      if (state.localOnlyLoopback && !answer.loopback) return "WRONG_BROWSER";
    }
    if (item.admin && !answer.passwordOk) return "PASSWORD_NEEDED";
    // Counted again now: orders made one after another can each be small enough, but not together.
    if (!inRoom && removes(item.action) && removed + item.bytes > MAX_DAY_BYTES) return "ASK_BYTES";
    return null;
  }
}
