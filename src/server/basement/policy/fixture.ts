// A made-up Mac for the tests: nothing here looks at the real one.
import type { Action, Mode } from "../../../shared/basement.ts";
import { prepare } from "./catalog.ts";
import { isInAnySpelling } from "./paths.ts";
import type { Asker, Constraint, Found, GuardedHit, Prepared, State, StoredRule } from "./types.ts";

export const HOME = "/Users/owner";
/** A Monday, 10:00 local time. */
export const NOW = new Date(2026, 11, 21, 10).getTime();
export const HASH = /^[0-9a-f]{64}$/;

const kind = (name: string, tier: "T1" | "T2" | null, more = {}) => ({ name, tier, gated: false, pick: false, toTrash: false, ...more });
const FOLDERS = [`${HOME}/.t3`, `${HOME}/dev/floor`];
const NAMES: Record<string, string> = { "com.apple.Terminal": "Terminal", "com.apple.finder": "Finder", "com.t3tools.t3code.service": "T3 Code" };

function match(targets: Parameters<State["guarded"]["match"]>[0]): GuardedHit[] {
  return targets.flatMap(({ bundleId, label, pid, path }) => {
    const name =
      NAMES[bundleId ?? label ?? ""] ?? (pid === 4242 ? "a dev server" : null) ??
      (path && FOLDERS.some((folder) => isInAnySpelling(path, folder) || isInAnySpelling(folder, path)) ? "a project" : null);
    return name ? [{ name, reason: "the tests say so.", guardedId: "g1" }] : [];
  });
}

export const state = (mode: Mode = "assist", more: Partial<State> = {}): State => ({
  now: NOW,
  mode,
  paused: false,
  env: {
    home: HOME,
    self: { folders: ["/opt/compainy"], ids: ["org.example.Self"], pids: [777] },
    categories: {
      user_caches: kind("Caches", "T1"),
      pkg_brew: kind("Homebrew", "T1"),
      pkg_cargo: kind("Cargo", "T2", { gated: true }),
      app_leftovers: kind("Leftovers", "T2", { pick: true, toTrash: true }),
      large_old_files: kind("Large old files", "T2", { pick: true, toTrash: true }),
      only_counted: kind("Only counted", null),
    },
    sensitiveExtra: ["~/secret-stuff"],
  },
  guarded: { match, folders: FOLDERS },
  overrides: [],
  rules: [],
  admin: { can: true },
  counts: { runActions: 0, runPending: 0, dayAuto: 0, dayBytes: 0, ruleDay: {}, adminRunning: false },
  machine: { idleHours: {}, diskFreeShare: null, diskFree: null, swap: null, pressure: null, ownerActive: null, protectedBuild: false },
  localOnlyLoopback: false,
  ...more,
});

export const counts = (more: Partial<State["counts"]>) => ({ counts: { ...state().counts, ...more } });
export const machine = (more: Partial<State["machine"]>) => ({ machine: { ...state().machine, ...more } });

export const nothing: Found = { targets: [], bytes: 0 };
export const tech: Asker = { who: "tech", ownerStarted: true };
export const room: Asker = { who: "owner", via: "basement" };
export const sure: Asker = { who: "owner", via: "basement", confirmed: true };
export const discord: Asker = { who: "owner", via: "discord" };

/** One good example of every action, with what would be found for it. */
export const EXAMPLES: Record<Action, { params: Record<string, unknown>; found?: Partial<Found> }> = {
  app_launch: { params: { bundleId: "com.apple.Safari" } },
  app_quit: { params: { bundleId: "com.spotify.client" } },
  app_force_quit: { params: { bundleId: "com.example.hung" } },
  process_signal: { params: { pid: 8841, startedAt: NOW - 1000, sig: "TERM" } },
  storage_clean: { params: { categoryIds: ["user_caches"] } },
  files_trash: { params: { paths: ["~/Downloads/a.dmg"] } },
  files_put_back: { params: { items: [{ original: "~/Downloads/a.dmg", trashPath: "~/.Trash/a.dmg", dev: 16777233, ino: 42 }] } },
  startup_disable: { params: { label: "com.lwouis.alt-tab-macos" } },
  startup_enable: { params: { label: "com.lwouis.alt-tab-macos" }, found: { byBasement: true } },
  daemon_remove: { params: { label: "com.nordvpn.macos.helper" }, found: { orphan: true } },
  leftovers_quarantine: { params: { paths: ["/Library/Application Support/Origin"] }, found: { orphan: true } },
  snapshot_delete: { params: { name: "com.apple.TimeMachine.2026-12-20-031502.local" } },
  kill_root_process: { params: { pid: 813, startedAt: NOW - 1000, sig: "TERM" }, found: { rootOwned: true } },
  quarantine_restore: { params: { quarantineId: "qtn_01KD4SK9C2H7WQ5RN8XF3AZ6TE", item: 0 } },
  dns_flush: { params: {} },
  btm_dump: { params: {} },
};
export const example = (action: Action) => ({ request: { action, params: EXAMPLES[action].params }, found: { ...nothing, ...EXAMPLES[action].found } });

export function ready(action: Action, params = EXAMPLES[action].params): Prepared {
  const prepared = prepare({ action, params }, state().env);
  if ("code" in prepared) throw new Error(prepared.why);
  return prepared;
}

export const rule = (effect: StoredRule["effect"], action: Action, match: Record<string, Constraint> = {}, more: Partial<StoredRule> = {}): StoredRule => ({
  id: `${effect}-${action}`, effect, action, match, when: null, trigger: null, maxPerDay: 10, until: null, on: true, proposed: false, madeVia: "basement", about: null, ...more,
});
