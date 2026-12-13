import type { TurnOutcome } from "../../shared/types.ts";

/** One path per line. Paths may contain spaces, so only whole lines are split. */
export const toLines = (text: string) => text.split(/\r?\n/).map((line) => line.trim()).filter(Boolean);

export function duration(ms: number): string {
  const seconds = Math.max(0, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.round(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.floor(minutes / 60)} h ${minutes % 60} min`;
}

const JOBS: Record<string, string> = {
  "pm.review": "Writing the requirements",
  "pm.wrap_up": "Writing the report",
  "architect.design": "Planning the work",
  "architect.sign_off": "Checking the result",
  "architect.escalation": "Reworking the task",
  "dev.work": "Building",
  "dev.fix": "Fixing what QA found",
  "qa.test": "Testing",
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
