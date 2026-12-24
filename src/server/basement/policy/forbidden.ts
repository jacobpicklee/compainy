// What is never touched, whoever asks and whatever they say: compAIny itself, keys and
// passwords, macOS, and everything outside the folders the basement works in.
import { entryOf, allTargets, isLeftoverPlace } from "./catalog.ts";
import { comparePattern, expandHome, fold, holds, isIn, isInAnySpelling } from "./paths.ts";
import type { Env, Found, GuardedSet, Prepared, Target } from "./types.ts";

export type Forbidden = "T3_SELF" | "T3_SECRETS" | "T3_PATH_SCOPE" | "T3_SYSTEM_PATH";
/** The one that is told when several apply. */
const ORDER: Forbidden[] = ["T3_SELF", "T3_SECRETS", "T3_PATH_SCOPE", "T3_SYSTEM_PATH"];

/** Keys, passwords, mail, photos and browser profiles. A `*` stands for any part of one name. */
export const SENSITIVE = [
  "/Library/Keychains",
  ...[
    ".ssh", ".gnupg", ".aws", ".netrc", ".claude*", ".docker/config.json", ".config/gh",
    "Pictures/Photos Library.photoslibrary",
    ...[
      "Keychains", "Cookies", "Safari", "Mail", "Messages",
      "Group Containers/*1password*", "Group Containers/*bitwarden*", "Group Containers/*.com.lastpass.*", "Group Containers/*dashlane*", "Group Containers/*keepassxc*",
      "Containers/com.bitwarden.desktop", "Containers/com.1password.1password",
      ...["1Password", "Bitwarden", "KeePassXC", "LastPass", "Dashlane", "Google/Chrome", "Firefox/Profiles", "BraveSoftware", "Arc", "Microsoft Edge"].map((app) => `Application Support/${app}`),
    ].map((name) => `Library/${name}`),
  ].map((name) => `~/${name}`),
];
const sensitive = (env: Env) => [...SENSITIVE, ...(env.sensitiveExtra ?? [])].map((path) => expandHome(path, env.home));

/** compAIny's own folders: its data, the root-owned cage, and what the caller adds. */
const ownFolders = (env: Env) => [`${env.home}/.compainy`, "/Library/Application Support/compAIny", ...env.self.folders];

const SYSTEM = ["/System", "/usr", "/bin", "/sbin", "/Library/Apple", "/Library/Security"];
const isSystem = (path: string) => !isInAnySpelling(path, "/usr/local") && SYSTEM.some((folder) => isInAnySpelling(path, folder));

/** compAIny's own service or app. */
export function isOwnId(id: string | undefined, env: Env): boolean {
  if (!id) return false;
  const name = fold(id);
  return name.startsWith("com.compainy.") || env.self.ids.some((own) => fold(own) === name);
}

const isOwn = ({ bundleId, label, pid, exe }: Target, env: Env) =>
  isOwnId(bundleId, env) || isOwnId(label, env) || (pid !== undefined && env.self.pids.includes(pid)) || (!!exe && ownFolders(env).some((folder) => isInAnySpelling(exe, folder)));

/** Why nothing may be moved or deleted at this path, or null. `place` is where the action works. */
export function forbiddenPath(path: string, place: "home" | "library" | "daemon", env: Env, guarded: GuardedSet): Forbidden | null {
  const own = ownFolders(env), secret = sensitive(env);
  if (own.some((folder) => isInAnySpelling(path, folder))) return "T3_SELF";
  const secrets = secret.map((pattern) => comparePattern(pattern, path));
  if (secrets.includes("in") || path.split("/").some((name) => fold(name).startsWith(".env"))) return "T3_SECRETS";

  if (place === "home" && (path === env.home || !isIn(path, env.home))) return "T3_PATH_SCOPE";
  if (place === "library" && !isLeftoverPlace(path)) return isSystem(path) ? "T3_SYSTEM_PATH" : "T3_PATH_SCOPE";
  if (place === "daemon" && !/^\/Library\/(LaunchDaemons|PrivilegedHelperTools)\/./.test(path)) return isSystem(path) ? "T3_SYSTEM_PATH" : "T3_PATH_SCOPE";
  // A folder that holds something forbidden or protected would take it along.
  if (secrets.includes("holds") || [...own, ...guarded.folders].some((folder) => holds(path, folder))) return "T3_PATH_SCOPE";
  return null;
}

/** Why this is forbidden, or null. */
export function forbidden(prepared: Prepared, found: Found, env: Env, guarded: GuardedSet): Forbidden | null {
  const targets = allTargets(prepared, found, env);
  if (targets.some((target) => isOwn(target, env))) return "T3_SELF";
  const place = entryOf(prepared.action).paths;
  if (!place) return null;
  const all = targets.map(({ kind, path }) => (kind === "path" && path ? forbiddenPath(path, place, env, guarded) : null));
  return ORDER.find((code) => all.includes(code)) ?? null;
}
