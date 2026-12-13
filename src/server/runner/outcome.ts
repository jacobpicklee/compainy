// Turns everything that can end a turn into one outcome, with an error the owner
// can act on.
import type { SDKAssistantMessageError, SDKRateLimitInfo, SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import type { TurnOutcome } from "../../shared/types.ts";
import type { UsageLimit } from "./types.ts";

export interface Ending {
  outcome: TurnOutcome;
  error: string | null;
  /** The session is of no more use; the next turn needs a new one. */
  sessionGone?: boolean;
}

export interface Evidence {
  aborted: boolean;
  /** A problem the runner found itself, such as an API key in use. */
  stopped: string | null;
  result: SDKResultMessage | null;
  /** The error on the last reply, when the API refused it. */
  replyError: SDKAssistantMessageError | null;
  limitRejected: boolean;
  /** What the SDK threw, and what the process wrote to stderr. */
  thrown: string | null;
  stderr: string;
}

const LOGIN = "Claude isn't logged in on this Mac, or the login has expired. Run `claude` in a terminal, log in with `/login`, then retry.";
const LIMIT = "The Claude plan's usage limit has been reached.";

export function endingOf(e: Evidence): Ending {
  if (e.aborted) return { outcome: "aborted", error: null };
  if (e.stopped) return error(e.stopped);
  const { result } = e;
  if (!result) return withoutResult(e);

  if (result.stop_reason === "refusal") {
    // What was refused stays in the session, so going on with it is refused again.
    return { ...error("Claude declined to do this for safety reasons. Reword the card or task, then retry."), sessionGone: true };
  }
  if (result.subtype === "success" && !result.is_error) return { outcome: "completed", error: null };
  if (result.subtype === "error_max_turns") return { outcome: "max_turns", error: "The agent used up its steps for one turn." };
  if (result.subtype === "error_max_budget_usd") return { outcome: "budget", error: "The agent used up its budget for one turn." };

  const text = result.subtype === "success" ? result.result : (result.errors ?? []).join("\n");
  const status = result.subtype === "success" ? result.api_error_status : null;
  const startup = result.subtype === "success" ? undefined : result.startup_failure_reason;
  return fromFailure(e, text, status ?? null, startup);
}

function withoutResult(e: Evidence): Ending {
  const text = [e.thrown, e.stderr].filter(Boolean).join("\n");
  const ending = fromFailure(e, text, null, undefined);
  if (ending.outcome !== "error" || ending.sessionGone || ending.error !== generic(text)) return ending;
  return error(`Claude Code stopped unexpectedly. Retrying usually helps.${detail(text)}`);
}

function fromFailure(e: Evidence, text: string, status: number | null, startup: string | undefined): Ending {
  if (startup === "resume_target_not_found" || /no conversation found/i.test(text)) {
    return {
      ...error("The agent's earlier session is no longer on this Mac, so it can't continue where it left off. Retry to start a new session."),
      sessionGone: true,
    };
  }
  if (startup === "sandbox_required_unavailable" || /sandbox.{0,60}(unavailable|required|not supported|cannot)/i.test(text)) {
    return error(`The sandbox for commands can't start, so the agent was not allowed to run.${detail(text)}`);
  }
  if (e.limitRejected || e.replyError === "rate_limit" || status === 429) return { outcome: "rate_limited", error: LIMIT };
  if (
    e.replyError === "authentication_failed" || status === 401 ||
    /not logged in|please run \/login|invalid (api key|bearer token)|oauth token (has )?(expired|revoked)/i.test(text)
  ) return error(LOGIN);
  switch (e.replyError) {
    case "oauth_org_not_allowed":
      return error("Your Claude organization doesn't allow this login to use Claude Code. Log in with another account using `claude` and `/login`.");
    case "account_on_hold":
    case "verification_required":
      return error("Your Claude account needs attention before agents can work. Open claude.ai and follow the message there.");
    case "billing_error":
      return error("Claude reports a billing problem with your plan. Check your plan at claude.ai/settings, then retry.");
    case "model_not_found":
      return error("Your plan can't use the model set for this agent. Choose another model for it, then retry.");
    case "overloaded":
    case "server_error":
      return error("Claude is having problems or is too busy right now. Retry in a few minutes.");
  }
  if (status && status >= 500) return error("Claude is having problems or is too busy right now. Retry in a few minutes.");
  if (/ENOTFOUND|ECONNREFUSED|ECONNRESET|ETIMEDOUT|unable to connect|connection error|fetch failed/i.test(text)) {
    return error("Claude couldn't be reached. Check your internet connection, then retry.");
  }
  return error(generic(text));
}

const generic = (text: string) => `The turn failed.${detail(text)}`;

/** Enough of the original message to search for, without any token it may quote. */
function detail(text: string): string {
  const clean = text
    .replace(/\x1b\[[0-9;]*m/g, "")
    .replace(/\b(sk-|Bearer\s+|eyJ)[\w.-]{8,}/g, "[hidden]")
    .replace(/\s+/g, " ")
    .trim();
  return clean ? ` Claude Code said: ${clean.length > 300 ? `${clean.slice(0, 300)}…` : clean}` : "";
}

function error(message: string): Ending {
  return { outcome: "error", error: message };
}

/** Why a login isn't the owner's plan, or null when it is. */
export function planProblem(account: { apiKeySource?: string; apiProvider?: string }): string | null {
  const key = account.apiKeySource;
  if (key && key !== "none" && key !== "oauth") {
    return "An API key is in use instead of your Claude plan, so the turn was stopped before it could cost money. Run `claude` in a terminal, then `/logout` and `/login` with your Claude plan.";
  }
  if (account.apiProvider && account.apiProvider !== "firstParty") {
    return `Claude Code is set up to use ${account.apiProvider} instead of your Claude plan, so the turn was stopped. Run \`claude\` in a terminal and \`/login\` with your Claude plan.`;
  }
  return null;
}

export function usageLimit(info: SDKRateLimitInfo): UsageLimit {
  // The SDK gives seconds since 1970. Its docs don't say whether this is a share or a
  // percentage, and other calls use percentages, so accept both.
  const used = info.utilization ?? null;
  return {
    type: info.rateLimitType ?? "unknown",
    utilization: used !== null && used > 2 ? used / 100 : used,
    resetsAt: info.resetsAt ? info.resetsAt * 1000 : null,
    rejected: info.status === "rejected",
    usingOverage: info.isUsingOverage === true || info.overageInUse === true,
  };
}

interface Window { utilization: number | null; resets_at: string | null }

/** The plan's limits as Claude's own usage screen has them, in percent and ISO time. */
export function planUsage(limits: Partial<Record<string, unknown>> | null | undefined): UsageLimit[] {
  return ["five_hour", "seven_day", "seven_day_opus", "seven_day_sonnet"].flatMap((type) => {
    const window = limits?.[type] as Window | null | undefined;
    if (typeof window?.utilization !== "number") return [];
    const resetsAt = window.resets_at ? Date.parse(window.resets_at) : NaN;
    return [{
      type, utilization: window.utilization / 100, resetsAt: Number.isNaN(resetsAt) ? null : resetsAt,
      rejected: false, usingOverage: false,
    }];
  });
}
