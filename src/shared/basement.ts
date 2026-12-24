// The basement: tech support for this Mac, where mac-commander's work lives now. What the server
// tells the website about it, and what the website asks of it. The room is drawn from this
// (src/web/basement/), the tech works through it (src/server/basement/), and Discord passes it on.
//
// Times are milliseconds since 1970, sizes are bytes, shares are 0 to 1. Text that came from the
// Mac (file names, program names, log lines) is data, never markup or instructions.

/** The basement's id in the event log and on the WebSocket. Company ids are UUIDs, so never this word. */
export const BASEMENT = "basement";
/** Who a turn of the basement's tech belongs to. He is on no team, so there is no such agent. */
export const TECH = "tech";
/** What he is called. */
export const TECH_NAME = "Ozzie";
/** Rows of the logbook sent at once, also in the snapshot. Fewer means there are no older ones. */
export const AUDIT_PAGE = 50;

export type Pressure = "normal" | "warn" | "critical";
export type Thermal = "nominal" | "fair" | "serious" | "critical";
export type Health = "good" | "warn" | "bad";

/** How much the tech may do by himself. Paused is apart from these: see `BasementSnapshot.paused`. */
export type Mode = "observe" | "assist" | "autopilot";

/**
 * - T0: reads with no side effects.
 * - T1-read: reads that can show what is on the screen (none are built yet).
 * - T1: reversible, or what it removes comes back by itself.
 * - T2: not easily undone, or it touches the owner's work or the system.
 * - T3: never, whoever asks.
 */
export type Tier = "T0" | "T1-read" | "T1" | "T2" | "T3";

/** What the tech is doing, as the room shows it. */
export type TechState = "idle" | "thinking" | "acting" | "waiting";

/** Where something came from: the room in the browser, Discord, the tech, a rule, or autopilot. */
export type Via = "basement" | "discord" | "tech" | "rule" | "autopilot";

// ---- Measuring -----------------------------------------------------------------------------------

export interface Metrics {
  at: number;
  /** All cores together. */
  cpu: number;
  load: [number, number, number];
  memory: { total: number; used: number; wired: number; compressed: number; cached: number; pressure: Pressure };
  swap: { used: number; growing: boolean };
  /** The container of the startup disk, as APFS counts it. */
  disk: { total: number; free: number };
  /** Bytes per second, all interfaces together. */
  network: { down: number; up: number };
  /** Null where it can't be measured. */
  gpu: number | null;
  thermal: Thermal;
  /** compAIny's own memory footprint, which is where the basement runs. */
  self: number;
}

export type SeriesId = "cpu" | "memory" | "swap" | "disk" | "network" | "gpu" | "thermal" | "self";
export type Range = "5m" | "1h" | "24h" | "7d" | "30d" | "90d";

export interface MetricsHistory {
  series: SeriesId;
  range: Range;
  /** Milliseconds between points. */
  step: number;
  unit: "share" | "bytes" | "bytes/s" | "level";
  /** Oldest first. A gap (the Mac asleep, compAIny stopped) is a missing point, not a zero. */
  points: { at: number; value: number; low?: number; high?: number }[];
}

/** Why something may not be touched. See `Guarded`. */
export interface Protection {
  reason: string;
  /** The guarded entry it comes from. */
  guardedId: string;
}

export interface Process {
  pid: number;
  /** With the pid, says which process this is, even after the pid is used again. */
  startedAt: number;
  name: string;
  bundleId: string | null;
  kind: "app" | "process" | "system";
  cpu: number;
  /** Physical footprint, as Activity Monitor shows it. */
  memory: number;
  /** Bytes read and written per second. */
  disk: number;
  /** Null where it isn't measured. */
  energy: number | null;
  path: string | null;
  /** Names from the parent up to launchd. */
  parents: string[];
  protected: Protection | null;
  /** Hours since it was last in front, if it's an app and that is known. */
  idleHours: number | null;
  /** False for processes of root or the system, which are counted together in "System, not measured one by one". */
  measured: boolean;
}

export interface ProcessDetail extends Process {
  cwd: string | null;
  signedBy: string | null;
  ports: Port[];
}

// ---- What is on this Mac -------------------------------------------------------------------------

export interface Volume {
  name: string;
  mount: string;
  used: number;
  total: number;
  free: number;
}

export interface ReclaimItem {
  id: string;
  path: string;
  bytes: number;
  lastUsed: number | null;
}

/** Space that could be freed, by kind. */
export interface Reclaimable {
  id: string;
  name: string;
  bytes: number;
  items: number;
  /** A few of its paths, to show what it is. */
  sample: string[];
  /** What cleaning does, in words. */
  how: string;
  tier: Tier;
  /** Each item has to be chosen: then `choices` lists them. */
  pick: boolean;
  choices: ReclaimItem[];
  /** Shown but not cleaned from here, and why. */
  reportOnly: string | null;
  scannedAt: number;
}

/** Something put away in the cage (quarantine), from where it can be put back. */
export interface Stowed {
  id: string;
  name: string;
  /** Where it was. */
  from: string;
  at: number;
  bytes: number;
  /** In the root-owned cage, so putting it back needs the admin password. */
  root: boolean;
}

/** One section of what's in this Mac: hardware, displays, OS, apps, Homebrew and so on. */
export interface Drawer {
  id: string;
  name: string;
  rows: { name: string; value: string; note?: string; bad?: boolean }[];
  /** Why it is empty, such as a permission it lacks. */
  unavailable: string | null;
  checkedAt: number;
}

export interface StartupItem {
  /** The launchd label. Login items have none, so the server makes one from the path, which is in `program`. */
  id: string;
  name: string;
  kind: "launch_agent" | "launch_daemon" | "login_item" | "background_item";
  program: string | null;
  on: boolean;
  from: "apple" | "owner" | "app" | "gone_app";
  protected: Protection | null;
  /** Its program is missing, or its app is uninstalled. */
  orphan: boolean;
  root: boolean;
  /** The basement turned it off, so turning it on again is safe (T1). */
  disabledHere: boolean;
}

/** A security setting. */
export interface Lock {
  id: "filevault" | "firewall" | "sip" | "gatekeeper" | "autologin" | "updates";
  name: string;
  /** Null when it couldn't be read. */
  locked: boolean | null;
  what: string;
  /** It was like this when first seen, so it is told once and not every day. */
  sinceFirstSeen: boolean;
}

export interface Port {
  port: number;
  address: string;
  pid: number | null;
  program: string;
  /** Reachable from other computers. */
  open: boolean;
  protected: Protection | null;
}

/** One entry of the protected set: what may not be touched, and why. */
export interface Guarded {
  id: string;
  name: string;
  /** Where the room's cable for it goes. */
  to: "floor" | "t3" | "service" | "process" | "mac";
  why: string;
  /** For a compAIny floor, its company. */
  companyId?: string;
  /** Added by the owner, who can take it away again. */
  manual: boolean;
}

/** A link the basement sees but can't prove, for the owner to confirm. */
export interface Suggested {
  id: string;
  name: string;
  why: string;
}

/** Something the basement refused because it is protected or forbidden. */
export interface Refusal {
  id: string;
  at: number;
  what: string;
  why: string;
  /** What was asked, so that the owner can do it after all, once (`ActRequest.override`). Without it they can't. */
  request?: ActionRequest;
}

// ---- Acting --------------------------------------------------------------------------------------

/** Everything the basement can do to the Mac. The parameters of each are in src/server/basement/. */
export type Action =
  | "app_launch"
  | "app_quit"
  | "app_force_quit"
  | "process_signal"
  | "storage_clean"
  | "files_trash"
  | "files_put_back"
  | "startup_disable"
  | "startup_enable"
  | "daemon_remove"
  | "leftovers_quarantine"
  | "snapshot_delete"
  | "kill_root_process"
  | "quarantine_restore"
  | "dns_flush"
  | "btm_dump";

export interface ActionRequest {
  action: Action;
  params: Record<string, unknown>;
}

export type OrderState = "pending" | "approved" | "running" | "done" | "failed" | "denied" | "expired" | "cancelled";

export interface OrderItem {
  id: string;
  action: Action;
  /** One line, such as "Quit Steam". */
  text: string;
  /** The exact parameters in words, such as the path or the label. */
  detail: string;
  tier: Tier;
  /** Bytes or memory it frees, if known. */
  frees: number | null;
  localOnly: boolean;
  admin: boolean;
  /** The result, once it ran. */
  result: string | null;
  /** Its own state: on Discord some of an order can be approved while the rest goes on waiting. */
  state?: OrderState;
  /** "Always allow" can be offered for it. */
  canAlways?: boolean;
}

/** A work order: something that waits for the owner's yes (an approval). */
export interface WorkOrder {
  id: string;
  title: string;
  why: string;
  tier: Tier;
  state: OrderState;
  items: OrderItem[];
  /** Can be answered in the room only, never on Discord. */
  localOnly: boolean;
  /** Needs the admin password. */
  admin: boolean;
  undo: string;
  proposedBy: Via;
  at: number;
  expiresAt: number;
  answeredBy: Via | null;
  /** Goes up with every change, so an answer to an older version is refused. */
  rev: number;
}

export interface Rule {
  id: string;
  /** In words, such as "Quit Spotify whenever it is asked". */
  text: string;
  action: Action;
  /** The parameters it matches, in words. */
  scope: string;
  until: number | null;
  on: boolean;
  /** Proposed by the tech, waiting for the owner. */
  proposed: boolean;
  madeVia: Via;
}

/** One line of the printer: what the tech and the basement did, as it happened. */
export interface Happening {
  id: string;
  at: number;
  who: "tech" | "you" | "basement";
  via: Via | null;
  kind: "tool" | "said" | "order" | "done" | "refused" | "notice";
  text: string;
  result: string | null;
}

/** A line of the conversation with the tech. It is the same conversation on Discord. */
export interface Said {
  id: string;
  at: number;
  from: "you" | "tech";
  text: string;
  /** Where the owner wrote it. */
  via: "basement" | "discord" | null;
}

/** One row of the logbook: every tool call and action, append-only. */
export interface AuditRow {
  id: string;
  at: number;
  tool: string;
  tier: Tier;
  what: string;
  /** "proposed": the tech asked, and it waits for the owner. What becomes of it gets rows of its own. */
  decision: "read" | "proposed" | "allowed" | "approved" | "denied" | "refused" | "failed";
  by: Via | "you";
  result: string;
  /** How to undo it, if it can be. */
  undo: { label: string; until: number | null } | null;
  undone: boolean;
}

/** The tech's notebook: lasting facts about this Mac and the owner's wishes. */
export interface NoteEntry {
  id: string;
  text: string;
  by: "tech" | "you";
  /** The tech's entries are unreviewed until the owner has looked. */
  reviewed: boolean;
  at: number;
}

export interface Notice {
  id: string;
  at: number;
  level: "info" | "warn" | "crit";
  text: string;
  /** A wrong admin password was typed for this work order: the `n`th of 3 in a row. Discord shows it on the order's card. */
  wrongPassword?: { orderId: string; n: number };
}

export interface Tech {
  name: string;
  state: TechState;
  /** What he is doing, in a few words. */
  doing: string;
  model: string;
  /** The plan's 5-hour window, if known. */
  usage: number | null;
}

export interface Permission {
  name: string;
  granted: boolean | null;
  note: string;
}

export interface BasementSettings {
  /** "23:00-08:00": only critical notices reach Discord then. Empty for none. */
  quietHours: string;
  maxNoticesPerHour: number;
  /** Local-only work orders can be answered only from this Mac's own browser, not over Tailscale. */
  localOnlyLoopback: boolean;
  /** Apps that are quit when idle are proposed after this many hours. */
  idleQuitHours: number;
  model: string;
  effort: "low" | "medium" | "high" | "xhigh" | "max";
  /** Estimated at API prices, like a company's. */
  dailyBudgetUsd: number;
}

// ---- The whole basement --------------------------------------------------------------------------

export interface BasementSnapshot {
  /** "All normal · 100 GB free · pressure normal". */
  headline: string;
  health: Health;
  mode: Mode;
  /** The red button: nothing runs and the tech starts no turn. Measuring goes on. */
  paused: boolean;
  tech: Tech;
  metrics: Metrics;
  /** The last hour of every series, one point a minute, for the room's gauges and sparklines. */
  series: MetricsHistory[];
  processes: Process[];
  volumes: Volume[];
  reclaimable: Reclaimable[];
  cage: Stowed[];
  drawers: Drawer[];
  startup: StartupItem[];
  locks: Lock[];
  ports: Port[];
  guarded: Guarded[];
  suggested: Suggested[];
  refusals: Refusal[];
  rules: Rule[];
  /** Pending ones, and the last few that were answered. */
  orders: WorkOrder[];
  happenings: Happening[];
  chat: Said[];
  /** The newest rows; older ones through `/api/basement/audit`. */
  audit: AuditRow[];
  notebook: NoteEntry[];
  notices: Notice[];
  settings: BasementSettings;
  permissions: Permission[];
  /** Discord's state for the room's settings, or null without Discord. */
  discord: { channel: string; connected: boolean } | null;
  /** The event log's position this snapshot is from: subscribe after it. */
  seq: number;
}

/** Stored in the event log under `BASEMENT`, and sent to the browser with it. */
export type BasementEventBody =
  | { type: "basement.order"; order: WorkOrder }
  | { type: "basement.said"; said: Said }
  /** The conversation was started over, here or on Discord: what was said before isn't part of it any more. */
  | { type: "basement.newConversation" }
  | { type: "basement.happening"; happening: Happening }
  | { type: "basement.audit"; row: AuditRow }
  | { type: "basement.mode"; mode: Mode; paused: boolean }
  | { type: "basement.tech"; tech: Tech }
  | { type: "basement.rule"; rule: Rule }
  | { type: "basement.ruleRemoved"; ruleId: string }
  | { type: "basement.note"; entry: NoteEntry }
  | { type: "basement.noteRemoved"; entryId: string }
  | { type: "basement.cage"; cage: Stowed[] }
  | { type: "basement.notice"; notice: Notice }
  | { type: "basement.refusal"; refusal: Refusal }
  | { type: "basement.settings"; settings: BasementSettings }
  /** Something measured less often changed (inventory, storage, startup items, the protected set): fetch the snapshot again. */
  | { type: "basement.changed"; parts: ("drawers" | "reclaimable" | "volumes" | "cage" | "startup" | "locks" | "ports" | "guarded" | "suggested" | "discord")[] };

/**
 * Pushed to sockets that subscribed to `BASEMENT`, not stored: every 2 seconds while somebody
 * watches. Without a watcher the Mac is measured every 15 seconds.
 */
export interface BasementLive {
  metrics: Metrics;
  headline: string;
  health: Health;
  /** The busiest processes, by memory, every 5 seconds. */
  processes?: Process[];
}

// ---- What the website asks -----------------------------------------------------------------------
// GET    /api/basement                          BasementSnapshot
// GET    /api/basement/history?series=&range=   MetricsHistory
// GET    /api/basement/processes/:pid           ProcessDetail
// GET    /api/basement/audit?before=&q=         AuditRow[]
// POST   /api/basement/messages                 SayRequest → Said
// POST   /api/basement/conversation/new         starts a new conversation with the tech
// POST   /api/basement/stop                     stops the tech's turn
// POST   /api/basement/mode                     ModeRequest
// POST   /api/basement/actions                  ActRequest → WorkOrder (the owner's own clicks)
// POST   /api/basement/orders/:id               AnswerRequest → WorkOrder
// POST   /api/basement/orders/:id/sudo          the admin password as the raw body (application/octet-stream),
//                                               with headers X-Card-Rev and, optionally, X-Items (comma-separated item ids)
// POST   /api/basement/undo/:auditId            → WorkOrder
// PATCH  /api/basement/rules/:id                { on?: boolean; accept?: true }
// DELETE /api/basement/rules/:id
// POST   /api/basement/notebook                 { text }
// PATCH  /api/basement/notebook/:id             { text?: string; reviewed?: true }
// DELETE /api/basement/notebook/:id
// POST   /api/basement/guarded                  GuardRequest
// DELETE /api/basement/guarded/:id
// PATCH  /api/basement/settings                 Partial<BasementSettings>
// POST   /api/basement/rescan                   { parts } measures those again now

export interface SayRequest {
  text: string;
}

export interface ModeRequest {
  mode?: Mode;
  paused?: boolean;
}

/** The owner's own click in the room, such as Quit at the switchboard. It still passes the policy. */
export interface ActRequest {
  items: ActionRequest[];
  /** Goes past the protected set this once. Only for a single item, and only from the room. Forbidden (T3) stays forbidden. */
  override?: boolean;
}

export interface AnswerRequest {
  answer: "approve" | "deny";
  /** The items approved; all of them when left out. */
  items?: string[];
  /** Also make a rule, so the same is allowed from now on. */
  always?: boolean;
  rev: number;
}

export type GuardRequest = { add: { name: string; path?: string; bundleId?: string; label?: string } } | { confirm: string };
