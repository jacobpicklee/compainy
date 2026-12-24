// The tools with which the tech asks for something to be done. He does nothing himself: each is a
// proposal to the basement's one way in, which runs it, makes a work order of it, or refuses it.
import { z } from "zod";
import type { Action, ActionRequest, WorkOrder } from "../../../shared/basement.ts";
import type { OfficeTool } from "../../runner/types.ts";
import { ACTIONS, isAction, MAX_ITEMS, needsAdmin, schemaOf } from "../policy/index.ts";
import { type Answer, reason, type Tool, type Turn } from "./kit.ts";
import { isOver, orderFor } from "./order.ts";

type Known = Exclude<Action, "files_put_back">;
/** What he may ask for: everything but putting files back, which only the owner's undo does. */
const MAY_ASK = ACTIONS.filter((action): action is Known => action !== "files_put_back");

const ACT: Record<Known, { what: string; doing: string }> = {
  app_launch: { what: "Opens an app.", doing: "Opening an app" },
  app_quit: { what: "Quits an app the normal way. It can still ask about unsaved work, and then it stays open.", doing: "Quitting an app" },
  app_force_quit: { what: "Ends an app at once, and unsaved work is lost. Only when app_quit didn't work.", doing: "Force quitting an app" },
  process_signal: { what: "Stops one process of the owner's. TERM first; KILL only when that didn't work. For apps, use app_quit.", doing: "Stopping a process" },
  storage_clean: { what: "Frees space in categories of storage_reclaimable. Those with `chooseItems` need `itemIds`.", doing: "Cleaning up the shelves" },
  files_trash: { what: "Moves files or folders of the home folder to the Trash. That frees nothing until the owner empties it.", doing: "Taking files to the Trash" },
  startup_disable: { what: "Stops something from starting at login. It goes into the cage and can be turned on again.", doing: "Turning off a startup item" },
  startup_enable: { what: "Turns a startup item on again.", doing: "Turning on a startup item" },
  daemon_remove: { what: "Puts a root helper of an app that's gone into the cage.", doing: "Taking out a helper of a gone app" },
  leftovers_quarantine: { what: "Puts what a gone app left in /Library into the cage.", doing: "Putting leftovers into the cage" },
  snapshot_delete: { what: "Deletes one local Time Machine snapshot. It can't be undone.", doing: "Deleting a snapshot" },
  kill_root_process: { what: "Stops a process of root that isn't part of macOS.", doing: "Stopping a process of root" },
  quarantine_restore: { what: "Puts something from the cage back where it was.", doing: "Taking something out of the cage" },
  dns_flush: { what: "Empties the DNS cache.", doing: "Emptying the DNS cache" },
  btm_dump: { what: "Writes macOS's full list of background items into a file for the owner.", doing: "Listing the background items" },
};

/** Its password is asked for all of an order at once. */
const PASSWORD = " Needs the owner's admin password, which they type on the work order in the basement.";
const WAITS = "Tell the owner in a short message what waits and where, then end your turn. You'll hear how it went.";

export function actingTools(tool: Tool, turn: Turn): OfficeTool[] {
  const { basement, id, ownerStarted, signal } = turn;
  const { acting } = basement;
  const shown = (order: WorkOrder) => orderFor(order, basement.hasDiscord());

  async function propose(requests: ActionRequest[], why: string): Promise<Answer> {
    const { ran, waiting, refused } = await acting.propose(requests, { why, turn: id, ownerStarted, signal });
    const titles = (orders: WorkOrder[]) => orders.map(({ title }) => title).join(", ");
    const said = [
      ran && (isOver(ran) ? `${ran.state === "done" ? "Done" : "Didn't work"}: ${ran.title}` : `Still running: ${ran.title}`),
      waiting.length && `Waits for the owner: ${titles(waiting)}`,
      refused.length && `Refused: ${refused.map(({ text, why }) => `${text}. ${why}`).join(" ")}`,
    ].filter(Boolean).join(". ");
    if (ran && !isOver(ran)) turn.follow(ran.id);
    if (ran || waiting.length) turn.did(said);
    return {
      said,
      refused: !ran && !waiting.length,
      decision: ran ? "allowed" : waiting.length ? "proposed" : "refused",
      tier: (ran ?? waiting[0])?.tier ?? "T3",
      data: {
        ...(ran && { ran: shown(ran) }),
        ...(waiting.length && { waiting: waiting.map(shown), next_step: WAITS }),
        ...(refused.length && { refused: refused.map(({ text, why }) => ({ untrusted: { what: text, why } })), about_refusals: "A refusal stands. Don't look for another way to the same end: say why, and what else would help." }),
        ...(ran && !isOver(ran) && { note: "It takes longer. You'll hear how it went." }),
      },
    };
  }

  return [
    ...MAY_ASK.map((action) => {
      const { what, doing } = ACT[action];
      const { shape } = schemaOf(action) as unknown as z.ZodObject;
      return tool(action, `${what}${needsAdmin(action) ? PASSWORD : ""}`, { ...shape, reason }, { doing, quiet: true }, ({ reason, ...params }) =>
        propose([{ action, params }], reason as string));
    }),

    tool("propose_batch", `Asks for up to ${MAX_ITEMS} things on one work order, so the owner answers once. Each item is one of your tools that act, with its input but without the reason. What needs the admin password goes on an order of its own.`,
      {
        reason,
        items: z.array(z.strictObject({ tool: z.string().max(64), args: z.record(z.string(), z.unknown()) })).min(1).max(MAX_ITEMS),
      },
      { doing: "Writing a work order", quiet: true },
      ({ items, reason }) => {
        const wrong = items.find(({ tool }) => !isAction(tool) || !(MAY_ASK as Action[]).includes(tool));
        if (wrong) throw new Error(`"${wrong.tool}" isn't something that can go on a work order.`);
        return propose(items.map(({ tool, args }) => ({ action: tool as Action, params: args })), reason);
      }),

    tool("approval_status", "How a work order stands, or without an id the latest ones. You don't have to ask how one goes on: you'll hear when it's answered.",
      { order: z.string().max(64).optional() },
      { doing: "Looking through the work orders", paged: true },
      ({ order: wanted }) => {
        if (!wanted) return { said: "The latest work orders", data: {}, list: { name: "orders", items: acting.recent().reverse().map(shown) } };
        const order = acting.order(wanted);
        return { said: `${order.title}: ${order.state}`, data: { ...shown(order), ...(order.state === "pending" && { next_step: "It still waits. End your turn; you'll hear how it went." }) } };
      }),

    tool("approval_cancel", "Takes back a work order of yours that still waits, when it isn't needed any more.",
      { order: z.string().max(64), reason },
      { doing: "Taking back a work order", quiet: true },
      ({ order, reason }) => {
        const taken = acting.withdraw(order, reason);
        turn.did(`Took back: ${taken.title}`);
        return { said: `Took back: ${taken.title}`, data: shown(taken), decision: "allowed" };
      }),
  ];
}
