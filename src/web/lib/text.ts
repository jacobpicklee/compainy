import { isWorker, OPTIONAL_ROLES, type ActivityState, type Agent, type FormerRole, type OptionalRole, type Role, type TurnOutcome, type Worker } from "../../shared/types.ts";

const JOB_TITLES: Record<Role, string> = {
  pm: "Project Manager",
  senior_dev: "Developer",
  qa: "QA",
  reviewer: "Code Reviewer",
  uiux: "UI/UX Engineer",
  janitor: "Janitor",
};
export const ROLE_ORDER = Object.keys(JOB_TITLES) as Role[];
export const ROLE_NAMES: Record<Role | FormerRole, string> = {
  ...JOB_TITLES,
  architect: "Architect",
  junior_dev: "Junior Developer",
  infosec: "InfoSec",
  muse: "Muse",
  coach: "Coach",
};
/** Who works here now, in order. */
export const teamOf = (agents: Agent[]): Worker[] => agents.filter(isWorker).filter(({ away }) => !away).sort((a, b) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role));

export interface Job {
  /** Stays the same when somebody is hired for it or let go. */
  key: string;
  role: Role;
  /** Who does it now. */
  agent?: Worker;
  /** Set if the company can do without it. */
  optional?: OptionalRole;
}
/** Everybody who works here, and the jobs that somebody can be hired for. There can be several developers. */
export function jobsOf(agents: Agent[]): Job[] {
  const team = teamOf(agents);
  return ROLE_ORDER.flatMap((role): Job[] => {
    const optional = OPTIONAL_ROLES.find((other) => other === role);
    if (optional) return [{ key: role, role, agent: team.find((agent) => agent.role === role), optional }];
    return team.filter((agent) => agent.role === role).map((agent) => ({ key: agent.id, role, agent }));
  });
}

export const DOING: Record<ActivityState, string> = {
  idle: "Free right now", thinking: "Thinking", reading: "Reading", typing: "Writing", running: "Running a command", talking: "Talking", waiting: "Waiting for an answer",
};

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One path per line. Paths may contain spaces, so only whole lines are split. */
export const toLines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

/** As the Finder counts: 1 GB is a thousand MB. */
export function size(bytes: number): string {
  const mb = bytes / 1e6;
  if (mb >= 999.5) return `${(mb / 1000).toFixed(1).replace(".0", "")} GB`;
  return mb < 1 ? "less than 1 MB" : `${Math.round(mb)} MB`;
}

/** Also of old turns, for jobs that nobody does any more. */
const JOBS: Record<string, string> = {
  "pm.review": "Looking at the card",
  "pm.wrap_up": "Writing the report",
  "uiux.mockup": "Making a mock-up",
  "qa.reproduce": "Reproducing the bug",
  "architect.design": "Planning the work",
  "architect.sign_off": "Checking the result",
  "architect.escalation": "Reworking the task",
  "architect.settle": "Settling a review",
  "dev.work": "Building",
  "dev.fix": "Fixing what was found",
  "reviewer.review": "Reviewing the code",
  "qa.test": "Testing",
  "infosec.check": "Checking the security",
  chat: "Talking with you",
};

export const jobName = (job: string) => JOBS[job] ?? (/(^|\.)answer$/.test(job) ? "Answering a question" : job);

export const OUTCOMES: Record<TurnOutcome, string> = {
  completed: "finished",
  rate_limited: "stopped by a plan limit",
  max_turns: "ran out of steps",
  budget: "reached its spending limit",
  aborted: "was stopped",
  error: "failed",
};

/** "Pocket Garden, Tiny Tools, and Lanternfish". */
export const listed = (names: string[]) => new Intl.ListFormat("en").format(names);
