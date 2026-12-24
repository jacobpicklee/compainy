import type { Action, ActionRequest } from "../../../shared/basement.ts";
import type { MacHelper } from "../helper/index.ts";
import type { InstalledApp } from "../storage/apps.ts";
import type { Leftover } from "../storage/leftovers.ts";
import type { StorageItem } from "../storage/scan.ts";
import type { Walker } from "../storage/walker.ts";
import type { Cage } from "./cage.ts";
import type { SudoSession } from "./sudo.ts";
import type { ProcessInfo } from "./system.ts";

/** What an action touches, for the policy to compare with the protected set. */
export type Target =
  | { kind: "app"; name: string; bundleId: string; path: string | null; team: string | null; pid: number | null; startedAt: number | null }
  | { kind: "process"; name: string; pid: number; startedAt: number; path: string; team: string | null }
  | { kind: "path"; path: string }
  | { kind: "startup"; name: string; label: string; domain: string; path: string; program: string | null; pid: number | null }
  | { kind: "snapshot"; name: string }
  | { kind: "category"; id: string };

/** What the policy has to know about it that isn't in the parameters. */
export interface Facts {
  running?: boolean;
  /** Part of macOS or signed by Apple. */
  platform?: boolean;
  /** Belongs to root. */
  root?: boolean;
  /** No installed app has its team or its maker's name. Checked again right before it runs. */
  orphan?: boolean;
  /** The basement turned this startup item off (or put it back before), so changing it is safe. */
  ours?: boolean;
  /** What it moves away, where that isn't what it `frees`. */
  bytes?: number;
  /** storage_clean: the highest tier of what it cleans. */
  tier?: "T1" | "T2";
  /** storage_clean: it cleans build caches, which may not go while a protected build runs. */
  gated?: boolean;
}

/** A request that was looked at: what exactly it would do, and what was found. It survives JSON, for the journal. */
export interface Prepared<Was = unknown> {
  action: Action;
  /** As they were understood, with every default filled in. */
  params: Record<string, unknown>;
  /** One line, such as "Quit Spotify". */
  text: string;
  /** Exactly what: ids, paths, labels. */
  detail: string;
  /** What it means for the owner. */
  impact: string;
  /** How it can be undone, in words. */
  undo: string;
  /** Bytes or memory it frees, if known. */
  frees: number | null;
  /** Needs the admin password. */
  admin: boolean;
  /** For an admin action, exactly what sudo would run. */
  commands: string[][];
  targets: Target[];
  facts: Facts;
  /** What it was when it was looked at. Compared again right before it runs. */
  was: Was;
}

export type Draft<Was> = Omit<Prepared<Was>, "action" | "params" | "admin" | "commands"> & { commands?: string[][]; /** Where it isn't what its kind says. */ admin?: boolean };

/** How to take it back: an ordinary request, so it can go through the policy like any other. */
export interface Undo {
  /** For a button, such as "Open Spotify again". */
  label: string;
  request: ActionRequest;
  until: number | null;
  /** Needs the admin password again. */
  admin: boolean;
}

export interface Outcome {
  /** Everything was done. */
  ok: boolean;
  /** Not everything, but something was. */
  partial: boolean;
  /** What happened, in words. */
  said: string;
  /**
   * Why not. `stale`: it isn't what it was, so nothing was done. `password`: sudo refused it
   * halfway. `timeout`: it may still be running. `stopped`: the caller stopped it between steps.
   */
  why?: "stale" | "password" | "timeout" | "stopped" | "failed";
  changed: {
    /** Measured from the free space before and after, unless `estimated`. */
    freed?: number;
    estimated?: boolean;
    /** Moved to the Trash, which frees nothing until it's emptied. */
    trashed?: number;
    pids?: number[];
    paths?: string[];
    cageId?: string;
  };
  undo: Undo | null;
  /** Nothing was done: compAIny runs with pretend agents. */
  pretend?: true;
  /** What sudo ran, for the logbook. Never the password. */
  commands?: { command: string[]; exitCode: number }[];
  /** btm_dump: the list. */
  output?: string;
}

export interface RunOptions {
  /** For admin actions, from `unlock`. */
  sudo?: SudoSession;
  /** Called before every step. Throwing stops it there, such as when the basement was paused. */
  beforeStep?: () => void;
}

export interface Ran {
  /** -1 when it didn't end in time. */
  exitCode: number;
  stdout: string;
  stderr: string;
}

/** Everything outside, so that tests can pretend all of it. */
export interface Mac {
  home: string;
  /** compAIny's data folder. */
  data: string;
  /** `/Library`. */
  library: string;
  uid: number;
  /** Who root's files belong to: 0. */
  root: number;
  helper: MacHelper;
  walker: Walker;
  cage: Cage;
  run(command: string[], options?: { timeoutMs?: number; env?: Record<string, string>; background?: boolean }): Promise<Ran>;
  process(pid: number): ProcessInfo | null;
  signal(pid: number, signal: "TERM" | "KILL"): void;
  /** The programs that run now, by path. */
  running(): string[];
  /** Physical footprint, or null. */
  footprint(pid: number): number | null;
  freeBytes(): number;
  /** A command line tool's path, or null when it isn't installed. */
  tool(name: string): string | null;
  /** Looked at now, not remembered: an app can come back. */
  apps(): Promise<InstalledApp[]>;
  /** What uninstalled apps left, from the last scan. */
  leftovers(): Leftover[];
  /** What the last scan found of a kind of space, or null when it was never scanned. */
  scanned(category: string): StorageItem[] | null;
  login: LoginItems;
  /** Why a file or folder may not be cleaned, or null. Cleaning leaves such things out instead of refusing everything. */
  guarded(path: string): string | null;
  /** Whether something protected is building now, so build caches have to stay. */
  building(): boolean;
  now(): number;
  /** How often to look whether something is gone. */
  pollMs: number;
}

/** What the owner has macOS open at login, by path. */
export interface LoginItems {
  list(): { name: string; path: string }[];
  /** False when macOS didn't do it. */
  add(path: string): boolean;
  remove(path: string): boolean;
}

export interface Kind<Params, Was> {
  admin: boolean;
  /** Looks, and changes nothing. Throws a Refusal: 403 for what is forbidden whoever asks. */
  prepare(mac: Mac, params: Params): Promise<Draft<Was>>;
  /** Why it isn't what it was, or null. */
  check(mac: Mac, prepared: Prepared<Was>): Promise<string | null>;
  run(mac: Mac, prepared: Prepared<Was>, options: RunOptions): Promise<Outcome>;
  /** After a crash: whether it was done. */
  settled(mac: Mac, prepared: Prepared<Was>): Promise<"done" | "not done" | "unknown">;
}

/** Any kind, for the table of all of them. */
// biome-ignore lint: the table can't name every kind's own types
export type AnyKind = Kind<any, any>;
