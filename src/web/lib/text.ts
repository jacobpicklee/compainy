import type { ActivityState, Agent, Hireable, Idea, Role, TurnOutcome } from "../../shared/types.ts";

export const ROLE_NAMES: Record<Role, string> = {
  pm: "Project Manager",
  architect: "Architect",
  senior_dev: "Developer",
  junior_dev: "Junior Developer",
  qa: "QA",
  reviewer: "Code Reviewer",
  infosec: "InfoSec",
  uiux: "UI/UX Engineer",
  muse: "Muse",
  janitor: "Janitor",
  coach: "Coach",
};
export const ROLE_ORDER = Object.keys(ROLE_NAMES) as Role[];
export const byRole = (a: Agent, b: Agent) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role);
/** Who works here now, in order. */
export const teamOf = (agents: Agent[]) => agents.filter((agent): agent is Agent & { role: Hireable } => !agent.away).sort(byRole);

export const DOING: Record<ActivityState, string> = {
  idle: "Free right now", thinking: "Thinking", reading: "Reading", typing: "Writing", running: "Running a command", talking: "Talking", waiting: "Waiting for an answer",
};

export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** One path per line. Paths may contain spaces, so only whole lines are split. */
export const toLines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

/** What an idea is, for a small note. Older ones have no summary, so theirs is the start of the body without Markdown. */
export function gist({ summary, body }: Pick<Idea, "summary" | "body">): string {
  if (summary) return summary;
  const plain = body
    .replace(/^\s*```[^]*?^\s*```/gm, "")
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/^\s*(#+|>|[-*+]|\d+\.)\s+(\[[ x]\] )?/gm, "")
    .replace(/[*`]|~~|\b_|_\b/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= 140) return plain;
  // One more than fits, to see whether a sentence or word ends there.
  const start = plain.slice(0, 141);
  return start.match(/^.*[.!?](?= )/)?.[0] ?? `${start.slice(0, 140).replace(/[\s,;:]*\s\S*$/, "")}…`;
}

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
  ideas: "Coming up with ideas",
  coaching: "Looking back at the week",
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
