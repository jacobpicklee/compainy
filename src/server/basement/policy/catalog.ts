// Everything the basement can do, and what the policy knows about each: which parameters it
// takes, its tier, whether a rule may allow it. This is code, so nothing can add to it at run
// time, and nobody who asks can say how dangerous something is.
import { createHash } from "node:crypto";
import { z } from "zod";
import type { Action, ActionRequest } from "../../../shared/basement.ts";
import { clean, hasUnseen, say, type Reason } from "./reasons.ts";
import { expandHome, fold, isIn, isInAnySpelling, isInTrash, pathProblem } from "./paths.ts";
import type { ActionParams, Env, Found, Prepared, Refused, Target } from "./types.ts";

/** `auto`: a rule may allow it. `ask`: a rule may only ask or forbid. `none`: no rule at all, except to forbid. */
export type RuleScope = "auto" | "ask" | "none";

interface Entry<P> {
  schema: z.ZodType<P>;
  /** Writes the parameters out in full, such as `~/` as the home folder. */
  complete?(params: P, env: Env): P;
  /** What is wrong with them beyond their shape, in words, or null. */
  problem?(params: P, env: Env): string | null;
  /** What is wrong with what was found on the Mac, in words, or null. */
  problemFound?(params: P, found: Found, env: Env): string | null;
  tier(params: P, found: Found, env: Env): "T1" | "T2";
  /** Can only be approved in the basement. What needs the admin password always is. */
  localOnly?(found: Found): boolean;
  /** Runs with sudo. These are the only ones that do. */
  admin?: true;
  /** The one exception: not every one of them needs it. Said only when it was looked at. */
  withoutAdmin?(found: Found): boolean;
  /** Removes something, even if it can come back: counts towards the 20 GB a day. */
  removes?: true;
  /** Never for the tech or a rule. */
  ownerOnly?: true;
  /** How its paths may lie: see forbidden.ts. */
  paths?: "home" | "library" | "daemon";
  rules(params: P, found: Found): RuleScope;
  /** The parameters that a rule which allows it has to say exactly. */
  pins: readonly string[];
  targets(params: P, env: Env): Target[];
}

// ---- The shapes ----------------------------------------------------------------------------------

const text = (pattern: RegExp, error: string) => z.string({ error }).regex(pattern, { error });
const bundleId = text(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, "that isn't a bundle id, such as com.apple.Safari.");
const label = text(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/, "that isn't a launchd label.");
// As the cage makes them: when, and a few letters.
const quarantineId = text(/^q_\d{8}T\d{6}Z_[0-9a-f]{8}$/, "that isn't the id of something in the cage.");
const pid = z.int().min(2, "pid 0 and 1 are the system's own.").max(99_999);
const startedAt = z.int("the start time is in whole milliseconds.").min(1).max(8.64e15);
const sig = z.enum(["TERM", "KILL"]);
const path = z.string().superRefine((value, ctx) => {
  const message = hasUnseen(value) ? "there is an invisible or control character in the path." : pathProblem(value);
  if (message) ctx.addIssue({ code: "custom", message });
});
const nothing = z.strictObject({});

/** The same path twice, in any spelling. */
const twice = (paths: string[]) => (new Set(paths.map(fold)).size < paths.length ? "the same path is in there twice." : null);
const repeated = (values: string[] = []) => new Set(values).size < values.length;

// ---- Storage -------------------------------------------------------------------------------------

/** Kinds of storage that are cleaned another way, or never. */
const NOT_CLEANED: Record<string, string> = {
  trash: "the Trash is the owner's to empty.",
  apfs_snapshots: "snapshots are deleted one by one, with snapshot_delete.",
  mail_attachments: "attachments of Mail and Messages are only counted.",
  system_data: "system data is only counted.",
};
/** What apps that are gone left behind. The owner says yes to each one by itself. */
const LEFTOVERS = "app_leftovers";

export const categoryOf = (env: Env, id: string) => (Object.hasOwn(env.categories, id) ? env.categories[id]! : null);
/** These kinds are cleaned only for the items that were named. */
export const needsItems = (env: Env, ids: string[]) => ids.some((id) => id === LEFTOVERS || categoryOf(env, id)?.pick);

function storageProblem({ categoryIds, itemIds }: ActionParams["storage_clean"], env: Env): string | null {
  if (repeated(categoryIds) || repeated(itemIds)) return "the same thing is in there twice.";
  for (const id of categoryIds) {
    if (Object.hasOwn(NOT_CLEANED, id)) return NOT_CLEANED[id]!;
    const category = categoryOf(env, id);
    if (!category) return `there is no kind of storage called “${id}”.`;
    if (!category.tier) return `${category.name}: this is only counted, never cleaned.`;
  }
  if (needsItems(env, categoryIds) && !itemIds?.length) return "the items have to be named one by one for this kind of storage.";
  if (categoryIds.includes(LEFTOVERS) && (categoryIds.length > 1 || itemIds?.length !== 1)) return "leftovers of apps go one at a time, each by itself.";
  return null;
}

// ---- /Library ------------------------------------------------------------------------------------

const LIBRARY = ["Application Support", "Caches", "Preferences", "LaunchAgents", "LaunchDaemons", "PrivilegedHelperTools", "Logs"].map((name) => `/Library/${name}`);
/** Where leftovers of an app that's gone may be taken from: in one of these folders, never the folder itself. */
export const isLeftoverPlace = (path: string) => LIBRARY.some((folder) => path !== folder && isIn(path, folder));

const MACOS = ["/System", "/usr/libexec", "/usr/sbin", "/usr/bin", "/bin", "/sbin"];
const isMacos = (exe: string | undefined) => !!exe && MACOS.some((folder) => isInAnySpelling(exe, folder));

const HOME_FOLDERS = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures", "Public", "Applications"];

function trashProblem(path: string, env: Env): string | null {
  if (HOME_FOLDERS.some((name) => fold(path) === fold(`${env.home}/${name}`))) return "that whole folder is too much. Name what is in it.";
  if (isInAnySpelling(path, `${env.home}/.Trash`)) return "that is in the Trash already.";
  return null;
}

const firstProblem = <T>(values: T[], check: (value: T) => string | null) => {
  for (const value of values) {
    const problem = check(value);
    if (problem) return problem;
  }
  return null;
};

const pathTargets = (paths: string[]): Target[] => paths.map((path) => ({ kind: "path", path }));
const foundPaths = (found: Found) => found.targets.flatMap(({ kind, path }) => (kind === "path" && path ? [path] : []));
const appTarget = ({ bundleId }: { bundleId: string }): Target[] => [{ kind: "app", bundleId }];

// ---- The list ------------------------------------------------------------------------------------

const never = () => "none" as const;
const askOnly = () => "ask" as const;
const T1 = () => "T1" as const;
const T2 = () => "T2" as const;
const admin = { admin: true, tier: T2, rules: never, pins: [] } as const;

const CATALOG: { [A in Action]: Entry<ActionParams[A]> } = {
  app_launch: {
    schema: z.strictObject({ bundleId, background: z.boolean().default(false) }),
    tier: T1,
    rules: () => "auto",
    pins: ["bundleId"],
    targets: appTarget,
  },
  app_quit: {
    schema: z.strictObject({ bundleId, timeoutS: z.int().min(1).max(30).default(10) }),
    tier: T1,
    rules: () => "auto",
    pins: ["bundleId"],
    targets: appTarget,
  },
  app_force_quit: {
    schema: z.strictObject({ bundleId }),
    tier: T2,
    rules: askOnly,
    pins: ["bundleId"],
    targets: appTarget,
  },
  process_signal: {
    schema: z.strictObject({ pid, startedAt, sig }),
    problemFound: (_, found) => (found.rootOwned ? "that process belongs to root, so it needs kill_root_process." : null),
    tier: T2,
    rules: askOnly,
    pins: ["pid", "startedAt", "sig"],
    targets: ({ pid, startedAt }) => [{ kind: "process", pid, startedAt }],
  },
  storage_clean: {
    schema: z.strictObject({
      categoryIds: z.array(text(/^[a-z][a-z0-9_]{1,63}$/, "that isn't a kind of storage.")).min(1).max(10),
      itemIds: z.array(text(/^it_[0-9a-f]{8}$/, "that isn't the id of a storage item.")).max(50).optional(),
    }),
    // No items and an empty list mean the same: the whole category.
    complete: ({ categoryIds, itemIds }) => (itemIds?.length ? { categoryIds, itemIds } : { categoryIds }),
    problem: storageProblem,
    tier: ({ categoryIds }, found, env) => (!found.careful && categoryIds.every((id) => categoryOf(env, id)?.tier === "T1") ? "T1" : "T2"),
    removes: true,
    paths: "home",
    rules: ({ categoryIds }) => (categoryIds.includes(LEFTOVERS) ? "ask" : "auto"),
    pins: ["categoryIds"],
    targets: ({ categoryIds }) => categoryIds.map((id) => ({ kind: "category", id })),
  },
  files_trash: {
    schema: z.strictObject({ paths: z.array(path).min(1).max(50) }),
    complete: ({ paths }, { home }) => ({ paths: paths.map((path) => expandHome(path, home)) }),
    problem: ({ paths }, env) => twice(paths) ?? firstProblem(paths, (path) => trashProblem(path, env)),
    // Again for where the paths really lead.
    problemFound: (_, found, env) => firstProblem(foundPaths(found), (path) => trashProblem(path, env)),
    tier: T2,
    removes: true,
    paths: "home",
    rules: askOnly,
    pins: ["paths"],
    targets: ({ paths }) => pathTargets(paths),
  },
  files_put_back: {
    schema: z.strictObject({ items: z.array(z.strictObject({ original: path, trashPath: path, dev: z.int().min(0), ino: z.int().min(1) })).min(1).max(50) }),
    complete: ({ items }, { home }) => ({
      items: items.map(({ original, trashPath, dev, ino }) => ({ original: expandHome(original, home), trashPath: expandHome(trashPath, home), dev, ino })),
    }),
    problem: ({ items }, { home }) =>
      twice(items.map(({ original }) => original)) ??
      firstProblem(items, ({ original, trashPath }) =>
        !isInTrash(trashPath, home) ? "only things in the Trash can be put back." : isInTrash(original, home) ? "the place to put it back to is in the Trash." : null,
      ),
    tier: T1,
    // With it, the tech could move anything from the Trash to anywhere in the home folder.
    ownerOnly: true,
    paths: "home",
    rules: never,
    pins: [],
    targets: ({ items }) => pathTargets(items.map(({ original }) => original)),
  },
  startup_disable: {
    schema: z.strictObject({ label, scope: z.enum(["user_agent", "login_item"]).default("user_agent") }),
    tier: T2,
    localOnly: (found) => !found.byBasement,
    rules: (_, found) => (found.byBasement ? "ask" : "none"),
    pins: ["label"],
    targets: ({ label }) => [{ kind: "startup", label }],
  },
  startup_enable: {
    schema: z.strictObject({ label, quarantineId: quarantineId.optional() }),
    // Safe only for what the basement itself turned off.
    tier: (_, found) => (found.byBasement ? "T1" : "T2"),
    rules: (_, found) => (found.byBasement ? "auto" : "none"),
    pins: ["label"],
    targets: ({ label }) => [{ kind: "startup", label }],
  },

  // The only ones that ever run with the admin password.
  daemon_remove: {
    ...admin,
    schema: z.strictObject({ label: text(/^[A-Za-z0-9][A-Za-z0-9._-]{2,127}$/, "that isn't a launchd label.") }),
    problem: ({ label }) => (fold(label).startsWith("com.apple.") ? "Apple's own services are never removed." : null),
    problemFound: (_, found) => (found.orphan ? null : "its app may still be installed. Only helpers of apps that are gone are removed."),
    paths: "daemon",
    targets: ({ label }) => [{ kind: "startup", label }],
  },
  leftovers_quarantine: {
    ...admin,
    schema: z.strictObject({ paths: z.array(path).min(1).max(20) }),
    problem: ({ paths }) =>
      twice(paths) ?? firstProblem(paths, (path) => (isLeftoverPlace(path) ? null : "leftovers have to be in one of the folders for apps in /Library.")),
    problemFound: ({ paths }, found) =>
      !found.orphan
        ? "their app may still be installed. Only leftovers of apps that are gone are put away."
        : foundPaths(found).some((real) => !paths.includes(real))
          ? "one of the paths leads somewhere else, through a link."
          : null,
    removes: true,
    paths: "library",
    targets: ({ paths }) => pathTargets(paths),
  },
  snapshot_delete: {
    ...admin,
    schema: z.strictObject({
      // A disk's path would make tmutil delete every snapshot on it, so only one snapshot's full name will do.
      name: text(/^com\.apple\.TimeMachine\.\d{4}-\d{2}-\d{2}-\d{6}\.local$/, "that isn't the name of one snapshot. A disk is never accepted."),
    }),
    targets: ({ name }) => [{ kind: "snapshot", id: name }],
  },
  kill_root_process: {
    ...admin,
    schema: z.strictObject({ pid, startedAt, sig }),
    problemFound: (_, found) =>
      !found.rootOwned
        ? "that process isn't root's, so it needs process_signal."
        : found.partOfMacos || found.targets.some(({ exe }) => isMacos(exe))
          ? "macOS's own processes are never stopped."
          : null,
    targets: ({ pid, startedAt }) => [{ kind: "process", pid, startedAt }],
  },
  quarantine_restore: {
    ...admin,
    schema: z.strictObject({ quarantineId, item: z.int().min(0).optional() }),
    // Only root's cage needs the password. In the owner's are their own startup items, and
    // turning one of those on again is as safe as startup_enable.
    withoutAdmin: (found) => found.rootOwned === false,
    tier: (_, found) => (found.rootOwned === false && found.byBasement ? "T1" : "T2"),
    targets: () => [],
  },
  dns_flush: { ...admin, schema: nothing, targets: () => [] },
  btm_dump: { ...admin, schema: nothing, targets: () => [] },
};

export const ACTIONS = Object.keys(CATALOG) as Action[];

/** The entry for an action. Loosely typed: the parameters it gets always come from `prepare` of the same action. */
export const entryOf = (action: Action): Entry<any> => CATALOG[action];
export const isAction = (name: unknown): name is Action => typeof name === "string" && Object.hasOwn(CATALOG, name);

/** The shape of an action's parameters. The hands read them with it too, so there is only one. */
export const schemaOf = (action: Action): z.ZodType<Record<string, unknown>> => entryOf(action).schema;

/** Runs with the admin password. Without what was found, the answer is the careful one. */
export const needsAdmin = (action: Action, found?: Found) => {
  const entry = entryOf(action);
  return !!entry.admin && !(found && entry.withoutAdmin?.(found));
};
/** Removes something, so its bytes count towards the 20 GB a day. */
export const removes = (action: Action) => !!entryOf(action).removes;

/** Everything it touches: what was found, and what the parameters name. */
export const allTargets = (prepared: Prepared, found: Found, env: Env): Target[] => [
  ...found.targets,
  ...entryOf(prepared.action).targets(prepared.params, env),
];

/** The names of the parameters an action takes, for rules. */
export const paramNames = (action: Action): string[] => Object.keys((entryOf(action).schema as unknown as z.ZodObject).shape);

// ---- Checking a request --------------------------------------------------------------------------

/** Far more than 50 paths need. */
const MAX_BYTES = 64 * 1024;

const refused = (code: Reason, values?: Record<string, string>): Refused => ({ code, why: say(code, values) });
export const sentence = (error: z.ZodError) => {
  const { path, message } = error.issues[0]!;
  return clean([path.join(", "), message].filter(Boolean).join(": "), 200);
};

/**
 * Checks an action and its parameters, and writes them out in full. The hash is of exactly
 * that, so the same action always has the same hash. Do this before looking anything up on
 * the Mac.
 */
export function prepare(request: ActionRequest, env: Env): Prepared | Refused {
  if (!isAction(request.action)) return refused("E_UNKNOWN_ACTION", { name: String(request.action) });
  const wrong = (detail: string) => refused("E_INVALID_PARAMS", { detail });
  let size: number;
  try {
    size = Buffer.byteLength(JSON.stringify(request.params) ?? "");
  } catch {
    return wrong("the parameters aren't plain data.");
  }
  if (size > MAX_BYTES) return wrong("there is too much in it.");
  const entry = entryOf(request.action);
  const parsed = entry.schema.safeParse(request.params);
  if (!parsed.success) return wrong(sentence(parsed.error));
  const params = entry.complete?.(parsed.data, env) ?? parsed.data;
  const problem = entry.problem?.(params, env);
  if (problem) return wrong(problem);
  // The shape puts the keys in one order, so this text is the same for the same parameters.
  const hash = createHash("sha256").update(`${request.action}\0${JSON.stringify(params)}`).digest("hex");
  return { action: request.action, params, hash } as Prepared;
}

