// How far one turn may go, and the defaults for a new company. Generous, so that an
// agent can read a large codebase and wait for long builds: these only catch turns
// that have gone wrong. What normally holds work back is the daily budget.
import type { CompanySettings, Settings } from "../../shared/types.ts";
import type { Access } from "../runner/types.ts";
import type { JobKind } from "../store.ts";

const MINUTE = 60_000;

export const JOB_LIMITS: Record<JobKind, { access: Access; maxTurns: number; maxUsd: number }> = {
  "pm.review": { access: "read", maxTurns: 150, maxUsd: 5 },
  "uiux.mockup": { access: "code", maxTurns: 500, maxUsd: 20 },
  "dev.work": { access: "code", maxTurns: 500, maxUsd: 25 },
  "dev.fix": { access: "code", maxTurns: 500, maxUsd: 25 },
  "reviewer.review": { access: "test", maxTurns: 250, maxUsd: 6 },
  "qa.test": { access: "test", maxTurns: 250, maxUsd: 6 },
  "infosec.check": { access: "test", maxTurns: 250, maxUsd: 6 },
  answer: { access: "read", maxTurns: 100, maxUsd: 5 },
};

/** The designer reads a little and draws a lot. */
export const DESIGN_LIMITS = { access: "read", maxTurns: 80, maxUsd: 5 } as const;

/** Muse reads the project to think of something new. */
export const IDEAS_LIMITS = { access: "read", maxTurns: 150, maxUsd: 5 } as const;
/** When Muse's daily turn may start, on this Mac's clock. */
export const IDEAS_HOUR = 9;
/** Ideas that Muse may suggest at once. */
export const MAX_IDEAS = 3;
/** With this many undecided ideas, the owner needs no more. */
export const MAX_OPEN_IDEAS = 9;

/** The Coach reads what was sent back, and the code it was about. */
export const COACHING_LIMITS = { access: "read", maxTurns: 150, maxUsd: 5 } as const;
/** When the Coach's weekly turn may start on a Monday, on this Mac's clock. */
export const COACHING_HOUR = 8;
/** The cards that the Coach looks back at: those worked on in this many days. */
export const COACHING_DAYS = 60;
/** The most that the Coach gets to read about them, in characters. */
export const MAX_COACHING_MATERIAL = 120_000;

/** When the Janitor's daily round may start, on this Mac's clock. */
export const CLEANING_HOUR = 4;

/** Answering the owner, who is waiting. */
export const CHAT_LIMITS = { access: "read", maxTurns: 60, maxUsd: 3 } as const;

/** A turn with no sign of life for this long counts as an error. One command may run for 30 minutes. */
export const SILENCE_MS = 45 * MINUTE;
/** How long an agent may go on after calling the tool that ends its job. */
export const GRACE_MS = 30_000;
/** Wait before the one retry after an error. */
export const RETRY_DELAY_MS = 10_000;
/** How often to look again for a folder that work is waiting for. */
export const LOOK_AGAIN_MS = MINUTE;
/** How long to hold back when a plan limit doesn't say when it resets. */
export const UNKNOWN_RESET_MS = 30 * MINUTE;

/** How long a deploy may take before it's told to stop, and then how long until it's made to. */
export const DEPLOY_MS = 60 * MINUTE;
export const DEPLOY_KILL_MS = 10 * MINUTE;

/** Rounds of checking, one after the other, before the owner decides about what is still open. */
export const MAX_REVIEW_ROUNDS = 3;
/** Tries to make the check pass, one after the other, before the owner is asked. */
export const MAX_CHECK_ROUNDS = 2;
/** Conflicts with the default branch that are sorted out without the owner when autoMerge is on. */
export const MAX_AUTO_CONFLICTS = 2;

export const DEFAULT_SETTINGS: Settings = { maxConcurrentTurns: 2, usagePauseAt: 0.8, turnMemoryGb: null, christmas: "auto" };

export const DEFAULT_COMPANY_SETTINGS: CompanySettings = {
  autoMerge: false,
  dailyBudgetUsd: 25,
  allowedDomains: [
    "registry.npmjs.org",
    "pypi.org",
    "files.pythonhosted.org",
    "index.crates.io",
    "static.crates.io",
    "github.com",
  ],
  readPaths: [],
  writePaths: [],
  copyPaths: [],
  localPorts: [],
  deployCommand: "",
  checkCommand: "",
  cleaning: [],
};
