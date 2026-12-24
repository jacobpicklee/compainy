// The basement's numbers and names in words. The contract has bytes, shares and times; what a
// person reads is made here.
import type {
  AuditRow, BasementSnapshot, Guarded, Happening, MetricsHistory, Port, Process, Range, Rule, SeriesId, StartupItem, Thermal, Tier, Via, WorkOrder,
} from "../../shared/basement.ts";
import { TECH_NAME } from "../../shared/basement.ts";
import { size } from "./text.ts";

const GIB = 1024 ** 3, MIB = 1024 ** 2;

/** Memory, as Activity Monitor counts it: 1 GB is 1024 MB. For files and disks there is `size`. */
export const memory = (bytes: number) =>
  bytes >= GIB * 9.95 ? `${tidy(bytes / GIB)} GB` : bytes >= MIB * 1023.5 ? `${(bytes / GIB).toFixed(1)} GB` : bytes >= MIB ? `${Math.round(bytes / MIB)} MB` : `${Math.round(bytes / 1024)} KB`;
const tidy = (n: number) => n.toFixed(1).replace(".0", "");
/** Bytes per second, as the network and the disk are sold. */
export const rate = (bytes: number) => (bytes >= 999_500 ? `${(bytes / 1e6).toFixed(1)} MB/s` : `${Math.round(bytes / 1000)} KB/s`);
export const percent = (share: number) => `${Math.round(share * 100)}%`;

const HEAT: Record<Thermal, string> = { nominal: "Cool", fair: "Warm", serious: "Hot", critical: "Too hot" };
const LEVELS = Object.values(HEAT);

export const SERIES: Record<SeriesId, { name: string; /** What the room shows it with. */ where: string }> = {
  cpu: { name: "CPU", where: "The lights on the racks" },
  memory: { name: "Memory", where: "The water tank" },
  swap: { name: "Swap", where: "The bucket under the tank" },
  disk: { name: "Disk free", where: "The shelves of boxes" },
  network: { name: "Network", where: "The tube along the ceiling" },
  gpu: { name: "GPU", where: "The fan in the last rack" },
  thermal: { name: "Heat", where: "The thermometer by the air conditioner" },
  self: { name: "compAIny itself", where: "The little server under the tech's desk" },
};
export const SERIES_IDS = Object.keys(SERIES) as SeriesId[];

/** What a series is now. */
export function valueOf(series: SeriesId, { metrics: m }: Pick<BasementSnapshot, "metrics">): string {
  switch (series) {
    case "cpu": return percent(m.cpu);
    case "memory": return `${memory(m.memory.used)} of ${memory(m.memory.total)}`;
    case "swap": return m.swap.used < MIB ? "None" : memory(m.swap.used);
    case "disk": return `${size(m.disk.free)} free`;
    case "network": return `↓ ${rate(m.network.down)} ↑ ${rate(m.network.up)}`;
    case "gpu": return m.gpu === null ? "Not measured" : percent(m.gpu);
    case "thermal": return HEAT[m.thermal];
    case "self": return memory(m.self);
  }
}

/** A point of a history in its own unit. */
export function inUnit({ series, unit }: Pick<MetricsHistory, "series" | "unit">, value: number): string {
  switch (unit) {
    case "share": return percent(value);
    case "bytes/s": return rate(value);
    case "level": return LEVELS[Math.min(LEVELS.length - 1, Math.max(0, Math.round(value)))]!;
    case "bytes": return series === "disk" ? size(value) : memory(value);
  }
}

export const RANGES: { id: Range; name: string; last: string; ms: number }[] = [
  { id: "5m", name: "5 min", last: "the last 5 minutes", ms: 300_000 }, { id: "1h", name: "1 hour", last: "the last hour", ms: 3_600_000 },
  { id: "24h", name: "24 hours", last: "the last 24 hours", ms: 86_400_000 }, { id: "7d", name: "7 days", last: "the last 7 days", ms: 7 * 86_400_000 },
  { id: "30d", name: "30 days", last: "the last 30 days", ms: 30 * 86_400_000 }, { id: "90d", name: "90 days", last: "the last 90 days", ms: 90 * 86_400_000 },
];

/** How long there is between points, in words. */
export function stepText(ms: number): string {
  const seconds = Math.round(ms / 1000);
  const [n, unit] = seconds < 60 ? [seconds, "second"] : seconds < 3600 ? [Math.round(seconds / 60), "minute"] : [Math.round(seconds / 3600), "hour"];
  return n === 1 ? `One point every ${unit}` : `One point every ${n} ${unit}s`;
}

/** The value at the top of a chart. Shares, memory and the disk always have the same scale, so that a flat line looks flat. */
export function topOf({ series, unit, points }: Pick<MetricsHistory, "series" | "unit" | "points">, { memory: ram, disk }: Pick<BasementSnapshot["metrics"], "memory" | "disk">): number {
  if (unit === "share") return 1;
  if (unit === "level") return LEVELS.length - 1;
  if (series === "memory") return ram.total;
  if (series === "disk") return disk.total;
  const least = { swap: GIB, network: 1e6, self: 128 * MIB }[series as string] ?? 1;
  return Math.max(least, ...points.map(({ value, high }) => Math.max(value, high ?? value))) * 1.1;
}

/** Where a chart draws: `x` and `y` go from 0 to 1, in pieces, because a gap (the Mac asleep) is no line. */
export function linesOf({ points, step }: Pick<MetricsHistory, "points" | "step">, from: number, to: number, top: number): { x: number; y: number }[][] {
  const lines: { x: number; y: number }[][] = [];
  let before = -Infinity;
  for (const { at, value } of points) {
    if (at < from || at > to) continue;
    // Points come a little early or late.
    if (at - before > step * 2.5) lines.push([]);
    lines.at(-1)!.push({ x: (at - from) / (to - from), y: Math.min(1, Math.max(0, value / top)) });
    before = at;
  }
  return lines;
}

// ---- Time ------------------------------------------------------------------

/** How long something still waits. */
export function left(until: number, now: number): string {
  const minutes = Math.ceil((until - now) / 60_000);
  if (minutes <= 0) return "any moment now";
  if (minutes < 90) return `in ${minutes} min`;
  return minutes < 2880 ? `in ${Math.round(minutes / 60)} hours` : `in ${Math.round(minutes / 1440)} days`;
}

// ---- Names -----------------------------------------------------------------

export const TIERS: Record<Tier, string> = { T0: "Only looks", "T1-read": "Only looks, at your screen", T1: "Safe, can be undone", T2: "Needs care", T3: "Never allowed" };

export const ORDER_STATES: Record<WorkOrder["state"], string> = {
  pending: "Waits for you", approved: "Approved", running: "Under way", done: "Done", failed: "It didn't work", denied: "Denied", expired: "Expired", cancelled: "Taken back",
};

/** Who or where something came from, in the middle of a sentence. */
export const VIA: Record<Via | "you", string> = { you: "you", basement: "you, down here", discord: "you, on Discord", tech: TECH_NAME, rule: "a rule", autopilot: "autopilot" };

const DECISIONS: Record<AuditRow["decision"], (by: string) => string> = {
  read: (by) => `only looked, by ${by}`, proposed: (by) => `proposed by ${by}`, allowed: (by) => `allowed by ${by}`, approved: (by) => `approved by ${by}`,
  denied: (by) => `denied by ${by}`, refused: (by) => `asked by ${by}, refused`, failed: (by) => `asked by ${by}, failed`,
};
export const decided = ({ decision, by }: Pick<AuditRow, "decision" | "by">) => DECISIONS[decision](VIA[by]);

export const canUndo = ({ undo, undone }: Pick<AuditRow, "undo" | "undone">, now: number) => undo !== null && !undone && (undo.until === null || undo.until > now);

export const HAPPENED: Record<Happening["kind"], string> = { tool: "looked", said: "said", order: "work order", done: "done", refused: "refused", notice: "notice" };

export const GUARDS: Record<Guarded["to"], string> = { floor: "A compAIny floor", t3: "T3 Code", service: "A service", process: "In use", mac: "macOS" };

const STARTS: Record<StartupItem["kind"], string> = { launch_agent: "Launch agent", launch_daemon: "Launch daemon", login_item: "Login item", background_item: "Background item" };
const MAKERS: Record<StartupItem["from"], string> = { apple: "from Apple", owner: "from you", app: "from an app", gone_app: "from an app that's gone" };
export const startsAs = ({ kind, from, root }: StartupItem) => [STARTS[kind], MAKERS[from], root && "runs as root"].filter(Boolean).join(" · ");

/** The owner's own and what's wrong first, Apple's last, so the few that the room shows are the ones that matter. */
export const inBreakerOrder = (items: StartupItem[]) => {
  const rank = ({ from, orphan }: StartupItem) => (orphan ? 0 : { owner: 1, app: 2, gone_app: 0, apple: 3 }[from]);
  return [...items].sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
};

const LOCAL = /^(127\.|::1$|\[::1\]$|localhost$)/;
export const reachable = ({ open, address }: Port) =>
  open ? "open to your network" : LOCAL.test(address) ? "this Mac only" : /^(100\.|fd7a:|tailscale)/i.test(address) ? "through Tailscale" : `on ${address}`;

export const ruleText = ({ scope, until }: Pick<Rule, "scope" | "until">, when: (at: number) => string) => `${scope}${until === null ? "" : ` · until ${when(until)}`}`;

/** Every program with the same name and pid is one for the page: a pid that is used again is another one. */
export const processKey = ({ pid, startedAt }: Pick<Process, "pid" | "startedAt">) => `${pid} ${startedAt}`;

export const NAMELESS = "A program without a name";
