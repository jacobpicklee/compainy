// The contract between the engine (which decides who works on what) and the
// thing that runs one agent turn. Two implementations: Claude and a fake.
import type { z } from "zod";
import type { TECH } from "../../shared/basement.ts";
import type { ActivityState, DESIGNER, Effort, Role, TurnOutcome, TurnUsage } from "../../shared/types.ts";

/**
 * What an agent may do in its working folder.
 * - none: nothing there at all, only the tools it is given (the basement's tech)
 * - read: read files only (PM, designer, and whoever answers the owner)
 * - code: read, edit, and run sandboxed commands (developers)
 * - test: read and run sandboxed commands, no edit tools (Code Reviewer, QA)
 */
export type Access = "none" | "read" | "code" | "test";

/** A tool the engine gives an agent to act on the company, e.g. submit_work. */
export interface OfficeTool<S extends z.ZodRawShape = z.ZodRawShape> {
  name: string;
  description: string;
  input: S;
  /** Returns the text the agent sees. Throw an Error to show the agent a problem it can fix. */
  handler(input: z.infer<z.ZodObject<S>>): Promise<string>;
}

export interface UsageLimit {
  /** e.g. "five_hour" or "seven_day". */
  type: string;
  /** 0 to 1, when known. */
  utilization: number | null;
  resetsAt: number | null;
  rejected: boolean;
  /** Paid extra usage has started. */
  usingOverage: boolean;
}

export interface RunRequest {
  role: Role | typeof DESIGNER | typeof TECH;
  model: string;
  effort: Effort;
  systemPrompt: string;
  prompt: string;
  /** Absolute path of the worktree the agent works in. */
  cwd: string;
  resumeSessionId: string | null;
  access: Access;
  tools: OfficeTool[];
  allowedDomains: string[];
  /** Absolute paths outside cwd that file tools and commands may also read. */
  readPaths: string[];
  /** Absolute paths outside cwd that commands may also write. File tools may not. */
  writePaths: string[];
  /** Ports of servers on this Mac that commands may reach besides the ones they start. */
  localPorts: number[];
  /** How many turns may run at once. They share the Mac's memory. */
  concurrentTurns: number;
  /** Memory this turn's commands may use together, in GB. Null: worked out from the Mac's. */
  turnMemoryGb: number | null;
  maxTurns: number;
  maxBudgetUsd: number;
  signal: AbortSignal;
  /** Called as soon as the session id is known, so an interrupted turn can be resumed. */
  onSession(sessionId: string): void;
  onActivity(state: ActivityState, detail: string | null): void;
  onUsageLimit(limit: UsageLimit): void;
}

export interface RunResult {
  outcome: TurnOutcome;
  error: string | null;
  sessionId: string | null;
  finalText: string | null;
  usage: TurnUsage;
}

/** A command that runs like one of an agent's, without an agent. */
export interface CommandRequest
  extends Pick<RunRequest, "cwd" | "allowedDomains" | "readPaths" | "writePaths" | "localPorts" | "concurrentTurns" | "turnMemoryGb" | "signal"> {
  command: string;
}

export interface CommandResult {
  /** "error": it never ran, or something other than the command went wrong. */
  outcome: "passed" | "failed" | "aborted" | "error";
  /** The end of what it printed, or what went wrong. */
  output: string;
}

export interface AgentRunner {
  /** Never rejects. Problems come back as an outcome. */
  run(request: RunRequest): Promise<RunResult>;
  command(request: CommandRequest): Promise<CommandResult>;
}
