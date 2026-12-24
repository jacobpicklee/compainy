// What the owner's own clicks in the basement ask of the server. The names of the parameters
// are in here only, and they are the ones that src/server/basement/policy/catalog.ts checks.
import type { ActionRequest, Process, Reclaimable, StartupItem, Stowed, WorkOrder } from "../../shared/basement.ts";

export const quit = ({ kind, bundleId, pid, startedAt }: Pick<Process, "kind" | "bundleId" | "pid" | "startedAt">, force: boolean): ActionRequest =>
  kind === "app" && bundleId
    ? { action: force ? "app_force_quit" : "app_quit", params: { bundleId } }
    // The time it started says that it's still the same program, also after the pid is used again.
    : { action: "process_signal", params: { pid, startedAt, sig: force ? "KILL" : "TERM" } };

/** What apps that are gone left behind. The server wants each of these by itself. */
const LEFTOVERS = "app_leftovers";

/** `chosen` has the ids of the items, of kinds where each has to be chosen. */
export const clean = (kinds: Pick<Reclaimable, "id" | "pick" | "choices">[], chosen: ReadonlySet<string>): ActionRequest[] =>
  kinds.flatMap(({ id, pick, choices }) => {
    const itemIds = choices.filter((item) => chosen.has(item.id)).map((item) => item.id);
    const request = (itemIds?: string[]): ActionRequest => ({ action: "storage_clean", params: { categoryIds: [id], ...(itemIds && { itemIds }) } });
    if (!pick) return [request()];
    return id === LEFTOVERS ? itemIds.map((item) => request([item])) : itemIds.length ? [request(itemIds)] : [];
  });

/** How a startup item is turned on or off, or null for one that can't be changed from here. */
export function flip({ id, kind, on, root, orphan, protected: guarded }: Pick<StartupItem, "id" | "kind" | "on" | "root" | "orphan" | "protected">): { request: ActionRequest; admin: boolean } | null {
  if (guarded) return null;
  // Of root's, only what an app left behind can go. It's put in the cage, and comes back from there.
  if (root || kind === "launch_daemon") return on && orphan ? { request: { action: "daemon_remove", params: { label: id } }, admin: true } : null;
  if (kind === "background_item") return null;
  if (!on) return { request: { action: "startup_enable", params: { label: id } }, admin: false };
  return { request: { action: "startup_disable", params: { label: id, scope: kind === "login_item" ? "login_item" : "user_agent" } }, admin: false };
}

export const putBack = ({ id }: Pick<Stowed, "id">): ActionRequest => ({ action: "quarantine_restore", params: { quarantineId: id } });

/**
 * Whether a password that was typed for these clicks can go with the order that came back:
 * only if the order is for exactly what was clicked, and nothing else got into it.
 */
export const isJust = (order: WorkOrder, asked: ActionRequest[]) =>
  order.items.length === asked.length && order.items.every(({ action }, i) => action === asked[i]!.action);

/** What became of a click. "running" goes on by itself, and the room shows how it ends. */
export function outcome({ state }: Pick<WorkOrder, "state">): "done" | "running" | "waits" | "failed" {
  if (state === "pending") return "waits";
  if (state === "done") return "done";
  return state === "approved" || state === "running" ? "running" : "failed";
}
