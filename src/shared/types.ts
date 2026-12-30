// The contract between the server and the website. See docs/design.md.
// Timestamps are epoch milliseconds. Ids are opaque strings.

import type { BasementEventBody, BasementLive } from "./basement.ts";
import type { ChristmasSetting, OfficeTheme } from "./theme.ts";

/** Every job that somebody can have here. */
export type Role = "pm" | "senior_dev" | "qa" | "reviewer" | "uiux" | "janitor";
/** Jobs that nobody can have any more. Old cards, turns and messages name those who had them, and they are `away` for good. */
export const FORMER_ROLES = ["architect", "junior_dev", "infosec", "muse", "coach"] as const;
export type FormerRole = (typeof FORMER_ROLES)[number];
/** Roles a company can do without. The PM, the Developer and QA are needed to finish a card. */
export const OPTIONAL_ROLES = ["reviewer", "uiux", "janitor"] as const satisfies readonly Role[];
export type OptionalRole = (typeof OPTIONAL_ROLES)[number];
export type Effort = "low" | "medium" | "high" | "xhigh" | "max";

export interface CompanySettings {
  /** Skip the owner's approval and merge finished cards straight away. Default false. */
  autoMerge: boolean;
  /** Stop starting turns once today's estimated usage reaches this. An API-price estimate, not a bill. */
  dailyBudgetUsd: number;
  /** Hosts that commands run by the team may reach. */
  allowedDomains: string[];
  /** Absolute paths outside the worktree that agents may also read, e.g. shared assets. */
  readPaths: string[];
  /** Absolute paths outside the worktree that commands may also write, e.g. a package cache. */
  writePaths: string[];
  /**
   * Git-ignored folders, relative to the repo, cloned from the owner's checkout into each new
   * worktree so builds start warm, e.g. "target" or "node_modules".
   */
  copyPaths: string[];
  /**
   * Ports of services on this Mac that commands may reach, e.g. 5432 for a local database.
   * Servers a command starts itself need no entry. Default [].
   */
  localPorts?: number[];
  /**
   * Run by the server in `repoPath` after the owner approved a card and it was merged, e.g.
   * "scripts/deploy.sh". Exit code 0 means it's live. `CODE_IS_BROKEN` means that nothing was put live,
   * because the merged code doesn't build or pass its tests: its developer gets the end of the output.
   * After any other, the owner gets the last line it printed. Not together with autoMerge, because it runs the team's code outside the sandbox.
   * Default "": merging is the end.
   */
  deployCommand?: string;
  /**
   * Run in the sandbox, in the card's folder, whenever the developer has handed the card in, e.g.
   * "scripts/check.sh". The card goes on only when it exits with 0. Otherwise the developer gets
   * the end of its output. Default "": only QA runs the tests.
   */
  checkCommand?: string;
  /** What the Janitor may throw away. Default []: nothing. */
  cleaning?: CleaningRule[];
}

/** Git-ignored files or folders in the company's repository that may go once they're old. */
export interface CleaningRule {
  /** Relative to the repository, e.g. "target/debug". The last part may hold "*", e.g. "target/content/*". */
  path: string;
  /** The newest ones that always stay, of what matches. 0 or more. */
  keep: number;
  /** Only what hasn't changed for this many days. 0 or more. */
  days: number;
  /** Only while the top folder of the path, e.g. "target", takes up more than this many GB. Null: always. */
  overGb: number | null;
}

/** Something in the repository that the Janitor looked at. */
export interface Leftover {
  /** Relative to the repository. */
  path: string;
  bytes: number;
  /** When anything in it last changed. */
  changedAt: number;
}

export interface Company {
  id: string;
  name: string;
  /** Absolute path of the one git repository this company works on. */
  repoPath: string;
  /** Cards branch from here and merge back here. */
  defaultBranch: string;
  /** A paused company starts no new turns. Running turns finish. */
  paused: boolean;
  settings: CompanySettings;
  /** How the office looks. Null or missing: nobody has decorated it yet. */
  theme?: OfficeTheme | null;
  /** Set while a designer works on the theme, or couldn't finish it. */
  decorating?: { state: "queued" | "working" | "failed"; error: string | null } | null;
  createdAt: number;
}

export type ActivityState =
  | "idle"
  | "thinking"
  | "reading"
  | "typing"
  | "running" // running a command
  | "talking" // sending a message to a colleague or the owner
  | "waiting"; // waiting for someone's answer

export interface Activity {
  state: ActivityState;
  /** Short and human-readable, e.g. "Editing src/app.ts". */
  detail: string | null;
  cardId: string | null;
  taskId: string | null;
  since: number;
}

export interface Agent {
  id: string;
  companyId: string;
  role: Role | FormerRole;
  name: string;
  personality: string;
  model: string;
  effort: Effort;
  /** Picks the look of the pixel sprite. */
  spriteSeed: number;
  /** Doesn't work here any more. Kept, because old cards and messages name them. */
  away?: boolean;
  activity: Activity;
}

/** Somebody whose job still exists. Only they get work. */
export type Worker = Agent & { role: Role };
export const isWorker = <T extends Pick<Agent, "role">>(agent: T): agent is T & { role: Role } => !FORMER_ROLES.some((role) => role === agent.role);

export type Column =
  | "inbox"
  | "pm_review"
  | "design"
  | "in_progress"
  | "qa"
  | "approval"
  | "deploying" // merged, and not live yet. Only in companies with a deploy command
  | "done"
  | "cancelled"; // not shown on the board by default

/** A PNG that somebody on the team shows the owner. The file is at GET /api/pictures/:id. */
export interface Picture {
  id: string;
  /** What it shows, in a few words. */
  caption: string;
  width: number;
  height: number;
}

export interface NeedsYou {
  reason: "question" | "approval" | "failed" | "stuck";
  text: string;
  /** The message to reply to, when reason is "question" or "stuck". */
  messageId: string | null;
}

/** Something the owner wants. Lives on the board. */
export interface Card {
  id: string;
  companyId: string;
  /** 1, 2, 3… within the company. */
  number: number;
  title: string;
  body: string;
  column: Column;
  needsYou: NeedsYou | null;
  /** Markdown. What the PM knows that isn't on the card, if anything. On old cards, what everybody worked from. */
  requirements: string | null;
  /** What the owner agreed the screens should look like. Null or missing: there was no mock-up. */
  mockup?: { text: string; pictures: Picture[] } | null;
  /** Markdown. Only on old cards: how QA made the reported bug happen, or that they couldn't. */
  reproduction?: string | null;
  /** Markdown written by the Architect. Only on old cards. */
  design?: string | null;
  /** Markdown. The developer's summary of the finished work, and how it was checked. */
  report: string | null;
  /** Markdown. Only on old cards: InfoSec's verdict. The others have it in the task's `verdicts`. */
  security?: string | null;
  branch: string | null;
  /** Ids of cards that this one builds on. Nobody starts on it, not even with a mock-up, before each of them is merged or cancelled: see `isInTheWay`. */
  waitsFor?: string[];
  /** The company's check command is running on it. */
  checking?: boolean;
  /**
   * Only in the column "qa": it's finished and gets merged by itself once the check has passed again, because
   * the default branch has moved since the last time.
   */
  merging?: boolean;
  /**
   * It was merged, but the deploy command found the code broken, so it's back with its developer. Set until
   * the fix is merged. Meanwhile nothing else of the company is deployed.
   */
  fixingDeploy?: boolean;
  /** The server has put it live. Otherwise done means merged. */
  deployed?: boolean;
  createdAt: number;
  updatedAt: number;
}

/** Whether a card in `waitsFor` still holds the other one back. */
export const isInTheWay = ({ column }: Pick<Card, "column">) => column !== "deploying" && column !== "done" && column !== "cancelled";

export type TaskStatus =
  | "todo" // nobody has started
  | "in_progress"
  | "review" // only on old cards
  | "qa" // being checked
  | "changes_requested"
  | "merged" // finished. The card waits for approval, or is past it
  | "cancelled";

/** Something wrong that a checker found. Every field is Markdown. */
export interface Finding {
  /** What is wrong, and for whom. */
  what: string;
  /** The place. */
  where: string;
  /** How they know: seen, or read in the code. */
  how: string;
  /** What to do instead. */
  instead: string;
}

/** What one checker handed in after looking at the whole card once. No findings: it passed. */
export interface Verdict {
  agentId: string;
  role: Role | FormerRole;
  /** 1, 2, 3… over the card's life. Those who looked side by side have the same number. */
  round: number;
  /** They only looked at whether a merge with the default branch kept both sides. */
  onlyMerge?: boolean;
  findings: Finding[];
  /** Markdown. What they ran and saw. */
  looked: string;
  /** Markdown. What they couldn't check. */
  unchecked: string | null;
  at: number;
}

/** The work on a card. A card has one, which is all of it. Old cards have several, made by the Architect for one developer each. */
export interface Task {
  id: string;
  companyId: string;
  cardId: string;
  /** 1, 2, 3… within the card. */
  number: number;
  title: string;
  /** Only on old cards. Otherwise the card says it all, and this is empty. */
  description: string;
  assigneeId: string;
  status: TaskStatus;
  /** The developer's latest hand-in summary. */
  summary: string | null;
  /** The finished work, from the latest hand-in. */
  pictures?: Picture[];
  /** What everybody who checked it handed in, oldest first. */
  verdicts?: Verdict[];
  // Only on old cards.
  acceptance?: string[];
  branch?: string | null;
  qaFailures?: number;
  qaReport?: string | null;
  review?: string | null;
  reviewRounds?: number;
  createdAt: number;
  updatedAt: number;
}

/** An agent id, "user" for the owner, or "system". */
export type Actor = string;

export type MessageKind =
  | "question" // expects an answer
  | "answer"
  | "handoff" // a card, a mock-up, finished work, changes the owner wants
  | "report" // what a checker found
  | "chat";

export interface Message {
  id: string;
  companyId: string;
  cardId: string | null;
  taskId: string | null;
  from: Actor;
  to: Actor;
  kind: MessageKind;
  /** Markdown. */
  body: string;
  /** One short in-character line for the speech bubble. */
  bubble: string | null;
  /** A question with pictures is a mock-up that waits for the owner's OK. */
  pictures?: Picture[];
  replyTo: string | null;
  /** Set on questions once answered. */
  answeredAt: number | null;
  createdAt: number;
}

export interface TurnUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  /** The SDK's estimate at API prices. Plan usage is not billed this way. */
  estimatedUsd: number;
}

export type TurnOutcome =
  | "completed"
  | "rate_limited"
  | "max_turns"
  | "budget"
  | "aborted"
  | "error";

/** Who a turn belongs to when a designer decorates the office. It isn't on the team, so there is no such agent. */
export const DESIGNER = "designer";

/** One run of one agent. */
export interface Turn {
  id: string;
  companyId: string;
  /** An agent id, DESIGNER, or the basement's TECH. */
  agentId: string;
  cardId: string | null;
  taskId: string | null;
  /** The kind of job, e.g. "pm.review", "chat" for the PM talking with the owner, or "decorate" for a designer. */
  job: string;
  startedAt: number;
  endedAt: number | null;
  outcome: TurnOutcome | null;
  error: string | null;
  usage: TurnUsage | null;
}

export const HAIRSTYLES = ["bun", "long", "side_part", "crop", "curls", "shaggy", "messy", "mop", "ponytail"] as const;
/** What the owner looks like in their suite. Colours are "#rrggbb". */
export interface OwnerLook {
  hair: (typeof HAIRSTYLES)[number];
  hairColour: string;
  skin: string;
  suit: string;
}

export interface Settings {
  /** Turns running at once across all companies. Default 2. */
  maxConcurrentTurns: number;
  /** Start nothing new once this share (0 to 1) of a plan limit is used. Default 0.8. */
  usagePauseAt: number;
  /** Memory the commands of one turn may use together, in GB. Null, the default: worked out from this Mac's. */
  turnMemoryGb: number | null;
  /** Christmas decorations in the whole building. Default "auto": in December and until January 6. */
  christmas?: ChristmasSetting;
  /** Picked at the mirror in the suite. Missing until then. */
  owner?: OwnerLook;
}

export interface EngineStatus {
  fake: boolean;
  runningTurns: number;
  queuedJobs: number;
  settings: Settings;
  /** Set while work is held back because of plan limits. */
  usagePause: { reason: string; until: number | null } | null;
  /** Latest known share of each plan limit, keyed by limit type, e.g. "five_hour". */
  planUsage: Record<string, { utilization: number | null; resetsAt: number | null }>;
}

// ---- Events ---------------------------------------------------------------
// Every change is appended to the event log, then sent to the browser. Events
// carry the whole new object, so a client just replaces what it has by id. Old
// logs also have events of types that don't exist any more, which a client skips.

export type EventBody =
  | { type: "company.updated"; company: Company }
  | { type: "agent.updated"; agent: Agent }
  | { type: "agent.activity"; agentId: string; activity: Activity }
  | { type: "card.updated"; card: Card }
  | { type: "task.updated"; task: Task }
  | { type: "message.updated"; message: Message }
  | { type: "turn.updated"; turn: Turn }
  | {
      type: "log";
      level: "info" | "warn" | "error";
      text: string;
      agentId: string | null;
      cardId: string | null;
      taskId: string | null;
    }
  | { type: "engine.status"; status: EngineStatus }
  /** Only under `BASEMENT` (shared/basement.ts). */
  | BasementEventBody;

export interface CompanyEvent {
  seq: number;
  /** Null for engine.status, which goes to every client and is not stored. */
  companyId: string | null;
  at: number;
  body: EventBody;
}

// ---- HTTP -----------------------------------------------------------------
// Errors are { error: string } with a 4xx or 5xx status. `error` is written
// for the owner to read.

/** GET /api/companies */
export interface CompanySummary {
  company: Company;
  agents: Agent[];
  openCards: number;
  needsYou: number;
  todayUsd: number;
}

/** GET /api/companies/:id */
export interface CompanySnapshot {
  company: Company;
  agents: Agent[];
  cards: Card[];
  tasks: Task[];
  /** The newest 500, oldest first. */
  messages: Message[];
  /** The newest 200, oldest first. */
  turns: Turn[];
  todayUsd: number;
  /** Subscribe from here to miss nothing. */
  lastSeq: number;
}

/** POST /api/companies -> Company */
export interface CreateCompanyRequest {
  name: string;
  /** Absolute path, or starting with "~/". */
  repoPath: string;
  /** Create the folder and a git repository if there isn't one. */
  createRepo?: boolean;
  /** Default: the branch checked out in the repo now. */
  defaultBranch?: string;
}

/** PATCH /api/companies/:id -> Company */
export interface UpdateCompanyRequest {
  name?: string;
  /** Affects new cards only; refused while cards are in progress. */
  defaultBranch?: string;
  paused?: boolean;
  settings?: Partial<CompanySettings>;
  /** Null takes the decorations down. */
  theme?: OfficeTheme | null;
}

/** POST /api/companies/:id/decorate -> Company. Has a designer look at the project and make a theme for it. */
export interface DecorateRequest {
  /** What the owner would like, in their own words. */
  wish?: string;
}

/** PATCH /api/agents/:id -> Agent */
export interface UpdateAgentRequest {
  name?: string;
  model?: string;
  effort?: Effort;
}

/** POST /api/companies/:id/staff -> Agent. Hires somebody for an optional role, or lets them go. */
export interface StaffRequest {
  role: OptionalRole;
  hired: boolean;
}

/** POST /api/companies/:id/cards -> Card */
export interface CreateCardRequest {
  title: string;
  body: string;
}

/** POST /api/companies/:id/messages -> Message. Says something to the PM that isn't about one card. */
export interface TellRequest {
  body: string;
}

/** POST /api/cards/:id/messages -> Message. `to` is an agent id. */
export interface SendMessageRequest {
  to: string;
  body: string;
  /** The question being answered. */
  replyTo?: string;
}

/** POST /api/cards/:id/request-changes -> Card */
export interface RequestChangesRequest {
  body: string;
}

/** GET /api/cards/:id/diff */
export interface CardDiff {
  /** Unified diff of the card's branch against the default branch. */
  patch: string;
  truncated: boolean;
}

/** GET /api/companies/:id/cleaning */
export interface Cleaning {
  /** What would go if the Janitor cleaned now. */
  going: Leftover[];
  /** Matches a rule and is old enough, but isn't safe to throw away. `why` is a sentence for the owner. */
  staying: (Leftover & { why: string })[];
  /** Big, old, and not on the list. */
  found: Leftover[];
  /** Why the Janitor can't clean right now, e.g. because card 3 is in progress. Null: they can. */
  blocked: string | null;
  /** The last time they cleaned. Null: never. */
  last: { at: number; bytes: number } | null;
}

/** GET /api/addresses */
export interface Addresses {
  /** Where the owner's other devices can open the website, over Tailscale. Often none. */
  addresses: string[];
}

// Also, with no request body:
//   GET  /api/status                      -> EngineStatus
//   PATCH /api/settings (Partial<Settings>) -> EngineStatus
//   POST /api/cards/:id/approve           -> Card   merge the branch, and deploy it if there is a deploy command
//   POST /api/cards/:id/retry             -> Card   run the failed job, or the deploy, again
//   POST /api/cards/:id/cancel            -> Card
//   POST /api/companies/:id/cleaning      -> Cleaning   cleans now
//   GET  /api/companies/:id/events?after=<seq>&limit=<n> -> CompanyEvent[]
//   GET  /api/pictures/:id                -> a PNG

// ---- WebSocket /ws --------------------------------------------------------

/** One subscription per socket. Missed events after `after` are sent first. `companyId` may be `BASEMENT`. */
export type ClientMessage = { type: "subscribe"; companyId: string; after: number };
export type ServerMessage =
  | { type: "event"; event: CompanyEvent }
  | { type: "error"; error: string }
  /** Only to sockets subscribed to `BASEMENT`. Not stored. */
  | { type: "basement.live"; live: BasementLive };
