// What the policy decides about, and everything it may look at. The policy does nothing itself:
// it reads no file, no clock and no setting. Whoever calls it looks things up first and passes
// them in, so the same question always gets the same answer.
import type { Action, Mode, Pressure, Tier, Via } from "../../../shared/basement.ts";
import type { Reason } from "./reasons.ts";

/** The parameters of every action, after `prepare`: complete, with absolute paths. */
export interface ActionParams {
  app_launch: { bundleId: string; background: boolean };
  app_quit: { bundleId: string; timeoutS: number };
  app_force_quit: { bundleId: string };
  /** `startedAt` in whole milliseconds, as in `Process`. With the pid it says which process this is. */
  process_signal: { pid: number; startedAt: number; sig: Signal };
  storage_clean: { categoryIds: string[]; itemIds?: string[] };
  files_trash: { paths: string[] };
  files_put_back: { items: PutBack[] };
  startup_disable: { label: string; scope: "user_agent" | "login_item" };
  startup_enable: { label: string; quarantineId?: string };
  daemon_remove: { label: string };
  leftovers_quarantine: { paths: string[] };
  snapshot_delete: { name: string };
  kill_root_process: { pid: number; startedAt: number; sig: Signal };
  /** `item` is one entry of the batch; without it, the whole batch. */
  quarantine_restore: { quarantineId: string; item?: number };
  dns_flush: Record<string, never>;
  btm_dump: Record<string, never>;
}

export type Signal = "TERM" | "KILL";

/** One recorded move to the Trash. `dev` and `ino` prove that it is still the same file. */
export interface PutBack {
  original: string;
  trashPath: string;
  dev: number;
  ino: number;
}

/** An action that passed the check of its parameters. `hash` stands for exactly this action with exactly these parameters. */
export type Prepared = { [A in Action]: { action: A; params: ActionParams[A]; hash: string } }[Action];

/** One thing an action touches. */
export interface Target {
  kind: "app" | "process" | "path" | "startup" | "snapshot" | "category";
  bundleId?: string;
  pid?: number;
  startedAt?: number;
  /** The executable's real path. */
  exe?: string;
  /** The real path, with symlinks followed and each name spelled as on the disk. */
  path?: string;
  /** The launchd label. */
  label?: string;
  /** A storage category or a snapshot. */
  id?: string;
  /** What it calls itself, to show. Text from the Mac: never decided on. */
  name?: string;
}

/** What was found on the Mac about an action, right before asking the policy. */
export interface Found {
  /** Everything it touches. The targets that the parameters name are added by the policy, so a forgotten one opens no hole. */
  targets: Target[];
  /** Bytes it removes or moves away. 0 if none. */
  bytes: number;
  /** The basement turned this startup item off (or made it), so its own record of it exists. */
  byBasement?: boolean;
  /** The process belongs to root. */
  rootOwned?: boolean;
  /** The program is part of macOS. */
  partOfMacos?: boolean;
  /** Something among it is less safe than its kind of storage usually is. Only ever makes it stricter. */
  careful?: boolean;
  /** Checked: no installed app belongs to this helper or these leftovers. */
  orphan?: boolean;
}

/** A kind of storage that can be cleaned. */
export interface Category {
  name: string;
  /** Null for what is only reported. */
  tier: "T1" | "T2" | null;
  /** A language or build cache: not cleaned while a protected build runs. */
  gated: boolean;
  /** Its items have to be chosen one by one. */
  pick: boolean;
  /** Its items go to the Trash. Otherwise they are deleted and come back by themselves. */
  toTrash: boolean;
}

/** Where the policy is at work. Doesn't change while the server runs. */
export interface Env {
  /** The owner's home folder, as a real path without a slash at the end. */
  home: string;
  /** compAIny itself: nothing here is ever touched, whoever asks. `~/.compainy` and the cage are always included. */
  self: { folders: string[]; ids: string[]; pids: number[] };
  categories: Record<string, Category>;
  /** More paths nobody may touch, on top of the built-in list. A `*` stands for any part of one name. */
  sensitiveExtra?: string[];
  /** More actions that can only be approved in the basement. Nothing takes one off the built-in list. */
  localOnlyExtra?: Action[];
}

export interface GuardedHit {
  /** What is protected, such as "Tailscale". */
  name: string;
  /** Why, such as "compAIny is reached through it". */
  reason: string;
  guardedId: string;
}

/** The protected set as it is now. */
export interface GuardedSet {
  /** The protected ones among these. A path counts when it is in, or holds, something protected. */
  match(targets: Target[]): GuardedHit[];
  /** The protected folders, as real paths. What holds one of them is never moved or deleted, not even with an override. */
  folders: string[];
}

/** The owner's "do it anyway" for one protected action. Made with `grantOverride`. */
export interface Override {
  hash: string;
  until: number;
  used: boolean;
}

/** Who asks. */
export type Asker =
  | { who: "tech"; /** The owner started this turn, by saying something. */ ownerStarted: boolean }
  | {
      who: "owner";
      via: "basement" | "discord";
      /** The room asked "are you sure?" for a T2 action, and the owner was. */
      confirmed?: boolean;
      /** The click came from this Mac's own browser, not over Tailscale. */
      loopback?: boolean;
    }
  | { who: "rule"; ruleId: string };

/** Whether actions with the admin password can be done at all right now. */
export type Admin =
  | { can: true }
  /** Three wrong passwords. */
  | { can: false; why: "locked"; until: number }
  /** The count of wrong passwords couldn't be read or saved, sudo wants no password (so typing one proves nothing), or the account is no admin. */
  | { can: false; why: "unreadable" | "no_password" | "not_admin" };

export interface Counts {
  /** Actions that the tech's current turn has run. */
  runActions: number;
  /** Work orders of the tech's current turn that wait for the owner. */
  runPending: number;
  /** Actions that ran by a rule or autopilot in the last 24 hours. */
  dayAuto: number;
  /** Bytes removed in the last 24 hours, whoever approved it, and those of approved orders that still have to run. */
  dayBytes: number;
  /** Times each rule ran in the last 24 hours. */
  ruleDay: Record<string, number>;
  /** An action with the admin password is running. */
  adminRunning: boolean;
}

/** The state of the Mac that a rule's conditions look at. Null or missing: not known. */
export interface Machine {
  /** Hours since each app was last in front, by bundle id. */
  idleHours: Record<string, number>;
  /** 0 to 1. */
  diskFreeShare: number | null;
  diskFree: number | null;
  swap: number | null;
  pressure: Pressure | null;
  /** Keyboard or mouse used in the last 10 minutes. */
  ownerActive: boolean | null;
  protectedBuild: boolean;
}

/** Everything else a decision depends on. */
export interface State {
  now: number;
  mode: Mode;
  paused: boolean;
  env: Env;
  guarded: GuardedSet;
  overrides: Override[];
  /** All of them: the ones that are off, only proposed or expired are skipped. */
  rules: StoredRule[];
  admin: Admin;
  counts: Counts;
  machine: Machine;
  /** The owner's setting: local-only orders are answered from this Mac's own browser only. */
  localOnlyLoopback: boolean;
}

export interface Refused {
  code: Reason;
  /** In words for the owner. */
  why: string;
}

export interface Decision {
  /** `ask` becomes a work order. */
  outcome: "allow" | "ask" | "refuse";
  code: Reason;
  /** The reason, in words for the owner. */
  why: string;
  /** T3 for everything that could never run: forbidden, unknown, or with parameters that are wrong. */
  tier: Tier;
  /** Can only be approved in the basement. */
  localOnly: boolean;
  /** Needs the admin password. */
  admin: boolean;
  /** Refused because it's protected, and the owner may do it anyway, once, in the basement. */
  overridable: boolean;
  /** Allowed because of the owner's override, which is used up as the action starts. */
  overridden: boolean;
  /** "Always allow" can be offered. */
  canAlways: boolean;
  /** Ran without asking, or was forbidden: tell the owner. */
  notice: boolean;
  ruleId: string | null;
  guarded: GuardedHit[];
  /** What was decided about, or null when the parameters were wrong. Run exactly this. */
  prepared: Prepared | null;
}

// ---- Rules ---------------------------------------------------------------------------------------

/** What one parameter has to be. Each has exactly one key. */
export type Constraint =
  | { eq: unknown }
  | { in: unknown[] }
  /** For paths: a folder, with a slash at the end. */
  | { prefix: string }
  /** For `bytes`, what the action would remove. */
  | { lte: number }
  | { gte: number };

export type Day = "mon" | "tue" | "wed" | "thu" | "fri" | "sat" | "sun";
export type Compare = "<" | "<=" | ">" | ">=" | "==";

export type Condition =
  | { all: Condition[] }
  | { any: Condition[] }
  | { not: Condition }
  /** The app wasn't in front for this long. */
  | { idleHours: number }
  /** Local time, "22:00" to "02:00" goes over midnight and belongs to the day it starts on. */
  | { timeWindow: { days?: Day[]; from: string; to: string } }
  | { metric: { name: "diskFreePercent" | "diskFreeGb" | "swapGb"; op: Compare; value: number } | { name: "pressure"; op: Compare; value: Pressure } }
  | { noProtectedBuild: boolean }
  | { ownerActive: boolean };

/** What would make a rule act by itself. Stored and checked, but nothing fires them yet. */
export type Trigger = { schedule: string } | { appIdle: Record<string, never> } | { incident: { kind: string } };

/** A rule as the database keeps it. The website gets `ruleView` of it. */
export interface StoredRule {
  id: string;
  /** Runs it without asking, always asks, or never does it. */
  effect: "auto" | "ask" | "deny";
  action: Action;
  /** By the parameter's name, or `bytes`. */
  match: Record<string, Constraint>;
  when: Condition | null;
  trigger: Trigger | null;
  maxPerDay: number;
  /** Null: for ever. For a proposed rule: the owner's usual time, counted from when it's accepted. */
  until: number | null;
  on: boolean;
  proposed: boolean;
  madeVia: Via;
  /** What it is about, such as "Spotify", to show instead of an id. Never from the tech. */
  about: string | null;
}
