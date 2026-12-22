// How much of the Mac agents' commands may use, and what is said when they are stopped.
// guardian.ts does the watching.
import { join } from "node:path";
import type { Measured } from "./processes.ts";

export const GB = 2 ** 30;

export interface Limits {
  /** Memory of one turn's commands together. */
  turnBytes: number;
  /** Memory of all turns' commands together. */
  allBytes: number;
  /** When macOS is critically short of memory, a turn that uses less than this isn't the cause. */
  blameBytes: number;
  processes: number;
  /** Disk space to leave free. */
  freeDisk: number;
  /** A turn that wrote less than this isn't what filled the disk. */
  blameWritten: number;
  /** Only for checks: a file with a `Signals`, used instead of asking macOS. */
  signalsFrom?: string;
}

export interface Signals {
  critical: boolean;
  freeDisk: number;
}

/** Times a turn's commands may be stopped before the turn ends. */
export const MAX_STOPS = 3;

/**
 * On a Mac with 16 GB: 10 GB for all turns, which leaves 6 for macOS and the owner's
 * programs, and 6 GB for one of them, or 8 when only one runs at a time.
 */
export function limitsFor(memory: number, concurrentTurns: number, turnMemoryGb: number | null): Limits {
  const turnBytes = turnMemoryGb === null
    ? memory * (concurrentTurns > 1 ? 3 / 8 : 1 / 2)
    : Math.min(turnMemoryGb * GB, memory * 3 / 4);
  return {
    turnBytes,
    allBytes: Math.max(memory * 5 / 8, turnBytes),
    blameBytes: memory / 32,
    processes: 500,
    freeDisk: 10 * GB,
    blameWritten: GB,
  };
}

export type Reason = "turn" | "all" | "critical" | "processes" | "disk";

/** One time that a turn's commands were stopped. */
export interface Stop {
  at: number;
  reason: Reason;
  bytes: number;
  limit: number;
  processes: number;
  top: { name: string; count: number; bytes: number }[];
}

export const stopsFile = (root: string) => join(root, "stopped");

export interface Use {
  root: string;
  bytes: number;
  processes: number;
}

/** Which turn's commands have to stop now, if any. `late`: its own guardian had its chance. */
export function verdict(input: {
  mine: string;
  uses: Use[];
  limits: Limits;
  critical: boolean;
  late: boolean;
  disk: { free: number; written: number };
}): { root: string; reason: Reason; limit: number } | null {
  const { mine, uses, limits, disk } = input;
  const own = uses.find((use) => use.root === mine);
  const stop = (reason: Reason, limit: number, root = mine) => ({ root, reason, limit });
  if (own) {
    if (own.bytes > limits.turnBytes) return stop("turn", limits.turnBytes);
    if (own.processes > limits.processes) return stop("processes", limits.processes);
    if (own.processes > 0 && disk.free < limits.freeDisk && disk.written > limits.blameWritten) return stop("disk", limits.freeDisk);
  }
  const biggest = uses.reduce<Use | null>((most, use) => (!most || use.bytes > most.bytes ? use : most), null);
  if (!biggest || (biggest.root !== mine && !input.late)) return null;
  if (uses.reduce((sum, use) => sum + use.bytes, 0) > limits.allBytes) return stop("all", limits.allBytes, biggest.root);
  if (input.critical && biggest.bytes > limits.blameBytes) return stop("critical", limits.blameBytes, biggest.root);
  return null;
}

export function biggestOf(processes: Measured[], by: "bytes" | "count"): Stop["top"] {
  return [...Map.groupBy(processes, (process) => process.name)]
    .map(([name, group]) => ({ name, count: group.length, bytes: group.reduce((sum, { bytes }) => sum + bytes, 0) }))
    .sort((a, b) => b[by] - a[by])
    .slice(0, 4);
}

const size = (bytes: number) => (bytes >= GB ? `${(bytes / GB).toFixed(1).replace(/\.0$/, "")} GB` : `${Math.round(bytes / 2 ** 20)} MB`);
const list = (stop: Stop) => stop.top.map(({ name, count, bytes }) => `${count} x ${name}, ${size(bytes)}`).join("; ");

/** Why the commands were stopped, and which they were. */
export function whatHappened(stop: Stop): string {
  const why = {
    turn: `together they used ${size(stop.bytes)} of memory, and one turn may use ${size(stop.limit)}`,
    all: `they used ${size(stop.bytes)} of memory, the most of all agents, who together may use ${size(stop.limit)}`,
    critical: `this Mac was about to run out of memory, and of all agents' commands yours used the most: ${size(stop.bytes)}`,
    processes: `they were ${stop.processes} processes at once, and one turn may have ${stop.limit}`,
    disk: `the disk was nearly full and they were writing a lot to it. Delete what you don't need before you go on`,
  }[stop.reason];
  return `compAIny stopped everything your commands were running, background servers too: ${why}. Running at that moment: ${list(stop)}.`;
}

/** What the agent is told. */
export function agentMessage(stop: Stop, stopsLeft: number): string {
  return `${whatHappened(stop)} `
    + "Don't run the same thing again: find out why it needs so much, close what is done with, or do less at a time. "
    + (stopsLeft === 1 ? "If this happens once more, your turn ends." : `If this happens ${stopsLeft} more times, your turn ends.`);
}

/** What the owner reads once the turn has been ended. */
export function ownerMessage(stop: Stop): string {
  const why = {
    turn: `used more than the ${size(stop.limit)} of memory one agent may use`,
    all: `took all agents together over ${size(stop.limit)} of memory`,
    critical: "ran while this Mac was about to run out of memory",
    processes: `started more than ${stop.limit} processes at once`,
    disk: "nearly filled the disk",
  }[stop.reason];
  const advice = {
    turn: "Say in the card how to run it with less, or allow more memory in Settings.",
    all: "Say in the card how to run it with less, or let fewer agents work at the same time in Settings.",
    critical: "Close programs that use a lot of memory, then retry.",
    processes: "Say in the card how to run it with fewer.",
    disk: "Free up some space, then retry.",
  }[stop.reason];
  return `The agent's commands had to be stopped ${MAX_STOPS} times to protect this Mac. The last time they ${why} (${list(stop)}). ${advice}`;
}
