// A work order in the words of the tools.
import type { OrderState, WorkOrder } from "../../../shared/basement.ts";

export const isOver = ({ state }: { state: OrderState }) => state !== "pending" && state !== "approved" && state !== "running";

/** Titles, details and results can have names of files and apps in them. */
export const orderFor = ({ id, state, tier, admin, localOnly, expiresAt, answeredBy, title, items }: WorkOrder) => ({
  order: id,
  status: state === "pending" ? "pending_approval" : state,
  tier,
  ...(state === "pending" && { answeredIn: localOnly ? ["basement"] : ["basement", "discord"], expiresAt: new Date(expiresAt).toISOString(), ...(admin && { needsPassword: true }) }),
  ...(answeredBy && { answeredBy }),
  items: items.map(({ action, tier, frees, state, text, detail, result }) => ({
    action, tier, status: state === "pending" ? "pending_approval" : state, ...(frees !== null && { frees }), untrusted: { what: text, detail, ...(result && { result }) },
  })),
  untrusted: { title },
});
