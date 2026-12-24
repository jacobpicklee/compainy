// What the owner reads: about an action, a work order and a rule. The exact parameters are
// always in it, because a name can say anything.
import type { Action, ActionRequest, Tier } from "../../../shared/basement.ts";
import { categoryOf, entryOf } from "./catalog.ts";
import { conditionText } from "./conditions.ts";
import { DAY } from "./limits.ts";
import { tilde } from "./paths.ts";
import { clean } from "./reasons.ts";
import type { Category, Constraint, Env, Found, Prepared, PutBack, StoredRule } from "./types.ts";

export interface ActionWords {
  /** One line, such as "Quit Steam". */
  text: string;
  /** The exact parameters, one per line where there are several. */
  detail: string;
  /** How it can be undone, or that it can't. */
  undo: string;
}

const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
/** Sizes as the room shows them. */
export function size(bytes: number): string {
  const [n, unit] = bytes >= 1024 ** 3 ? [bytes / 1024 ** 3, "GB"] : bytes >= 1024 ** 2 ? [bytes / 1024 ** 2, "MB"] : [bytes / 1024, "KB"];
  return `${n < 10 && unit === "GB" ? n.toFixed(1) : Math.round(n)} ${unit}`;
}

/** "steam" can be shown for "com.valvesoftware.steam", but the id is always in the detail. */
const nameOf = (found: Found, id: string) => {
  const name = found.targets.find((target) => target.name && (target.bundleId === id || target.label === id))?.name;
  return name ? clean(name) || id : id;
};
/** Paths of a whole kind of storage that are listed one by one. */
const MAX_PATHS = 50;
const started = (at: number) => new Date(at).toISOString().replace("T", " ").slice(0, 19);
const stop = (sig: "TERM" | "KILL", name: string) => (sig === "KILL" ? `Stop ${name} at once` : `Ask ${name} to stop`);
const cannot = (what: string) => `This can't be undone${what}`;
const TRASH = "Can be put back until the Trash is emptied";
const CAGE = "Can come out of the cage again, with your admin password";

/** The words for one action, as `OrderItem` and `WorkOrder.undo` want them. */
export function describe(prepared: Prepared, found: Found, env: Env): ActionWords {
  const show = (path: string) => clean(tilde(path, env.home), 1024);
  const real = found.targets.flatMap(({ kind, path }) => (kind === "path" && path ? [path] : []));
  switch (prepared.action) {
    case "app_launch": {
      const { bundleId, background } = prepared.params;
      return { text: `Open ${nameOf(found, bundleId)}`, detail: `${bundleId}${background ? ", in the background" : ""}`, undo: "Can be quit again from the logbook for a day" };
    }
    case "app_quit": {
      const { bundleId, timeoutS } = prepared.params;
      return {
        text: `Quit ${nameOf(found, bundleId)}`,
        detail: `${bundleId}, asked to quit as usual, up to ${count(timeoutS, "second")}. It can still ask about unsaved work`,
        undo: "Can be opened again from the logbook for a day",
      };
    }
    case "app_force_quit": {
      const { bundleId } = prepared.params;
      return { text: `Force ${nameOf(found, bundleId)} to quit`, detail: `${bundleId}. Unsaved work in it is lost`, undo: cannot(": unsaved work is gone") };
    }
    case "process_signal":
    case "kill_root_process": {
      const { pid, startedAt, sig } = prepared.params;
      const { exe, name } = found.targets.find((target) => target.pid === pid) ?? {};
      return {
        text: stop(sig, (name && clean(name)) || `process ${pid}`),
        detail: `${prepared.action === "kill_root_process" ? "A process of root: " : ""}pid ${pid}, started ${started(startedAt)} UTC, signal ${sig}${exe ? `\n${show(exe)}` : ""}`,
        undo: cannot(""),
      };
    }
    case "storage_clean": {
      const { categoryIds, itemIds } = prepared.params;
      const kinds = categoryIds.map((id) => ({ id, kind: categoryOf(env, id)! }));
      const names = kinds.map(({ kind }) => kind.name).join(", ");
      return {
        text: itemIds ? `Clean ${count(itemIds.length, "item")} of ${names}` : `Clean ${names}`,
        detail: [...kinds.map(({ id, kind }) => `${kind.name} (${id})${itemIds ? `: ${itemIds.join(", ")}` : ""}`), ...real.slice(0, MAX_PATHS).map(show), ...(real.length > MAX_PATHS ? [`and ${real.length - MAX_PATHS} more`] : [])].join("\n"),
        undo: storageUndo(kinds.map(({ kind }) => kind)),
      };
    }
    case "files_trash": {
      const { paths } = prepared.params;
      return { text: `Move ${paths.length === 1 ? clean(paths[0]!.split("/").at(-1)!) : count(paths.length, "item")} to the Trash`, detail: [...paths.map(show), ...real.filter((path) => !paths.includes(path)).map((path) => `leads to ${show(path)}`)].join("\n"), undo: TRASH };
    }
    case "files_put_back": {
      const { items } = prepared.params;
      return {
        text: `Put ${items.length === 1 ? clean(items[0]!.original.split("/").at(-1)!) : count(items.length, "item")} back from the Trash`,
        detail: items.map(({ original, trashPath }) => `${show(trashPath)} to ${show(original)}`).join("\n"),
        undo: "Can be moved to the Trash again",
      };
    }
    case "startup_disable": {
      const { label, scope } = prepared.params;
      return {
        text: `Turn off ${nameOf(found, label)} at login`,
        detail: scope === "login_item" ? `${label}, a login item: it isn't opened at login any more. It goes on running now` : `${label}, a launch agent: stops it now, and its file goes into the cage`,
        undo: "Can be turned on again from the logbook for 90 days, and from the cage after that",
      };
    }
    case "startup_enable": {
      const { label, quarantineId } = prepared.params;
      return {
        text: `Turn ${nameOf(found, label)} on at login`,
        detail: `${label}${quarantineId ? `, from the cage (${quarantineId})` : ""}${found.byBasement ? "" : ". The basement didn't turn it off"}`,
        undo: "Can be turned off again from the logbook for 90 days",
      };
    }
    case "daemon_remove": {
      const { label } = prepared.params;
      return { text: `Stop ${nameOf(found, label)} and put it in the cage`, detail: [`${label}, a helper that runs as root and whose app is gone`, ...real.map(show)].join("\n"), undo: CAGE };
    }
    case "leftovers_quarantine": {
      const { paths } = prepared.params;
      return { text: `Put ${count(paths.length, "leftover")} of an app that's gone in the cage`, detail: paths.map(show).join("\n"), undo: CAGE };
    }
    case "snapshot_delete": {
      const { name } = prepared.params;
      const date = name.slice("com.apple.TimeMachine.".length, -".local".length);
      return { text: `Delete the local snapshots of ${date.slice(0, 10)}`, detail: `${name}. Every snapshot of ${date} goes, on every disk that is connected`, undo: cannot("") };
    }
    case "quarantine_restore": {
      const { quarantineId, item } = prepared.params;
      return {
        text: item === undefined ? "Take something out of the cage" : "Take one thing out of the cage",
        detail: [`${quarantineId}${item === undefined ? ", all of it" : `, number ${item + 1}`}`, ...real.map(show)].join("\n"),
        undo: found.rootOwned === false ? "Can be turned off again from the logbook for 90 days" : cannot(" from the logbook"),
      };
    }
    case "dns_flush":
      return { text: "Forget the saved DNS answers", detail: "dscacheutil -flushcache, then killall -HUP mDNSResponder", undo: "Nothing to undo: they come back by themselves" };
    case "btm_dump":
      return { text: "Read the full list of background items", detail: "sfltool dumpbtm, which only reads", undo: "Nothing to undo: it only reads" };
  }
}

function storageUndo(kinds: Category[]): string {
  const trash = kinds.filter(({ toTrash }) => toTrash);
  if (trash.length === kinds.length) return TRASH;
  const back = "comes back by itself when needed";
  return trash.length ? `${trash.map(({ name }) => name).join(", ")}: can be put back until the Trash is emptied. The rest ${back}` : `Can't be undone, but it ${back}`;
}

// ---- A work order --------------------------------------------------------------------------------

const MANY: Record<Action, (n: number) => string> = {
  app_launch: (n) => `open ${count(n, "app")}`,
  app_quit: (n) => `quit ${count(n, "app")}`,
  app_force_quit: (n) => `force ${count(n, "app")} to quit`,
  process_signal: (n) => `stop ${count(n, "process", "processes")}`,
  storage_clean: (n) => `clean ${count(n, "kind")} of storage`,
  files_trash: (n) => `move files to the Trash${n > 1 ? ` in ${n} goes` : ""}`,
  files_put_back: (n) => `put files back from the Trash${n > 1 ? ` in ${n} goes` : ""}`,
  startup_disable: (n) => `turn off ${count(n, "startup item")}`,
  startup_enable: (n) => `turn on ${count(n, "startup item")}`,
  daemon_remove: (n) => `put ${count(n, "helper")} in the cage`,
  leftovers_quarantine: (n) => `put leftovers in the cage${n > 1 ? ` in ${n} goes` : ""}`,
  snapshot_delete: (n) => `delete the snapshots of ${count(n, "date")}`,
  kill_root_process: (n) => `stop ${count(n, "process", "processes")} of root`,
  quarantine_restore: (n) => `take ${count(n, "thing")} out of the cage`,
  dns_flush: () => "forget the saved DNS answers",
  btm_dump: () => "read the list of background items",
};
const TIERS: Tier[] = ["T0", "T1-read", "T1", "T2", "T3"];

/** The parts of a `WorkOrder` that follow from its items. */
export function describeOrder(items: { action: Action; words: ActionWords; tier: Tier; localOnly: boolean; admin: boolean; frees: number | null; override?: boolean }[]) {
  const actions = [...new Set(items.map(({ action }) => action))];
  const what = items.length === 1 ? items[0]!.words.text : actions.map((action) => MANY[action](items.filter((item) => item.action === action).length)).join(", ");
  const frees = items.reduce((sum, item) => sum + (item.frees ?? 0), 0);
  const title = `${what[0]!.toUpperCase()}${what.slice(1)}${frees ? ` · about ${size(frees)}` : ""}`;
  return {
    title: items.some(({ override }) => override) ? `Although it's protected: ${title}` : title,
    tier: items.reduce<Tier>((most, { tier }) => (TIERS.indexOf(tier) > TIERS.indexOf(most) ? tier : most), "T0"),
    localOnly: items.some(({ localOnly }) => localOnly),
    admin: items.some(({ admin }) => admin),
    undo: [...new Set(items.map(({ words }) => words.undo))].join(". "),
  };
}

// ---- Undoing -------------------------------------------------------------------------------------

/** How long the logbook offers to undo it, or null: as long as the file is in the Trash or the cage. */
export const undoWindow = (action: Action): number | null => ({ app_launch: DAY, app_quit: DAY, startup_disable: 90 * DAY, startup_enable: 90 * DAY } as Partial<Record<Action, number>>)[action] ?? null;

/**
 * The action that undoes this one, or null if nothing does. It's a request like any other: the
 * owner asks for it, and the policy decides again. `ran` is what doing it left behind.
 */
export function undoRequest(prepared: Prepared, ran: { quarantineId?: string; moved?: PutBack[] }): ActionRequest | null {
  const { quarantineId, moved } = ran;
  switch (prepared.action) {
    case "app_launch":
      return { action: "app_quit", params: { bundleId: prepared.params.bundleId } };
    case "app_quit":
      return { action: "app_launch", params: { bundleId: prepared.params.bundleId } };
    case "storage_clean":
    case "files_trash":
      return moved?.length ? { action: "files_put_back", params: { items: moved } } : null;
    case "startup_disable":
      return { action: "startup_enable", params: { label: prepared.params.label, ...(quarantineId && { quarantineId }) } };
    case "startup_enable":
      return { action: "startup_disable", params: { label: prepared.params.label } };
    case "daemon_remove":
    case "leftovers_quarantine":
      return quarantineId ? { action: "quarantine_restore", params: { quarantineId } } : null;
    default:
      return null;
  }
}

// ---- Rules ---------------------------------------------------------------------------------------

const RULE_VERB: Record<Action, [verb: string, rest: string]> = {
  app_launch: ["open", ""], app_quit: ["quit", ""], app_force_quit: ["force", " to quit"], process_signal: ["stop", ""],
  storage_clean: ["clean", ""], files_trash: ["move", " to the Trash"], files_put_back: ["put", " back from the Trash"],
  startup_disable: ["turn off", " at login"], startup_enable: ["turn on", " at login"], daemon_remove: ["remove the helper", ""],
  leftovers_quarantine: ["put", " in the cage"], snapshot_delete: ["delete the snapshot", ""], kill_root_process: ["stop root's process", ""],
  quarantine_restore: ["take", " out of the cage"], dns_flush: ["forget the saved DNS answers", ""], btm_dump: ["read the background items", ""],
};
const ANYTHING: Partial<Record<Action, string>> = {
  app_launch: "any app", app_quit: "any app", app_force_quit: "any app", process_signal: "any process", storage_clean: "any storage",
  startup_disable: "any startup item", startup_enable: "any startup item", files_trash: "any file",
};

function constraintText(constraint: Constraint): string {
  if ("lte" in constraint) return `up to ${size(constraint.lte)}`;
  if ("gte" in constraint) return `${size(constraint.gte)} or more`;
  if ("prefix" in constraint) return `${constraint.prefix}…`;
  const value = "eq" in constraint ? constraint.eq : constraint.in;
  return Array.isArray(value) ? value.join("eq" in constraint ? ", " : " or ") : String(value);
}

/** The rule in one sentence, such as "Quit Spotify whenever it is asked". */
export function ruleText({ effect, action, match, when, trigger, about }: StoredRule): string {
  const { bytes, ...rest } = match;
  // The parameters that say what, and after them the ones that only say how.
  const main = [...entryOf(action).pins, "itemIds"];
  const said = Object.entries(rest).filter(([name]) => main.includes(name)).map(([, constraint]) => constraintText(constraint));
  const how = Object.entries(rest).filter(([name]) => !main.includes(name)).map(([name, constraint]) => `${name} ${constraintText(constraint)}`);
  const what = about ?? (said.join(", ") || (ANYTHING[action] ?? ""));
  const [verb, after] = RULE_VERB[action];
  const doing = `${verb}${what && ` ${what}`}${after}${[...how, ...(bytes ? [constraintText(bytes)] : [])].map((text) => `, ${text}`).join("")}`;
  const start = trigger && ("schedule" in trigger ? `, ${trigger.schedule}` : "appIdle" in trigger ? ", when it's idle" : `, at trouble with ${trigger.incident.kind}`);
  const first = effect === "deny" ? `Never ${doing}` : effect === "ask" ? `Always ask before: ${doing}` : `${doing[0]!.toUpperCase()}${doing.slice(1)}${start ? "" : " whenever it is asked"}`;
  return clean(`${first}${start ?? ""}${when ? `, when ${conditionText(when)}` : ""}`, 300);
}

/** All of what it matches, with the ids and in full: this is what the owner says yes to. */
export function ruleScope({ effect, action, match, when, maxPerDay }: StoredRule): string {
  const parts = Object.entries(match).map(([name, constraint]) => (name === "bytes" ? constraintText(constraint) : `${name} ${constraintText(constraint)}`));
  if (when) parts.push(`when ${conditionText(when)}`);
  if (effect === "auto") parts.push(`at most ${maxPerDay} a day`);
  return clean(`${action.replaceAll("_", " ")}: ${parts.join("; ") || "everything"}`, 16_384);
}
