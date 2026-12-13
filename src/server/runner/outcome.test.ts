import { expect, test } from "bun:test";
import type { SDKResultMessage } from "@anthropic-ai/claude-agent-sdk";
import { endingOf, planProblem, planUsage, usageLimit, type Evidence } from "./outcome.ts";

const nothing: Evidence = {
  aborted: false, stopped: null, result: null, replyError: null, limitRejected: false, thrown: null, stderr: "",
};
const result = (fields: Record<string, unknown>) =>
  ({ type: "result", subtype: "success", is_error: false, stop_reason: "end_turn", result: "", errors: [], ...fields }) as unknown as SDKResultMessage;
const end = (evidence: Partial<Evidence>) => endingOf({ ...nothing, ...evidence });

test("a finished turn", () => {
  expect(end({ result: result({}) })).toEqual({ outcome: "completed", error: null });
});

test("limits the runner sets", () => {
  expect(end({ result: result({ subtype: "error_max_turns", is_error: true }) }).outcome).toBe("max_turns");
  expect(end({ result: result({ subtype: "error_max_budget_usd", is_error: true }) }).outcome).toBe("budget");
});

test("abort wins over whatever it caused", () => {
  expect(end({ aborted: true, thrown: "process aborted" })).toEqual({ outcome: "aborted", error: null });
});

test("plan limits", () => {
  const failed = result({ is_error: true, result: "limit", api_error_status: 429 });
  expect(end({ result: failed }).outcome).toBe("rate_limited");
  expect(end({ result: result({ is_error: true }), replyError: "rate_limit" }).outcome).toBe("rate_limited");
  expect(end({ thrown: "exited", limitRejected: true }).outcome).toBe("rate_limited");
  // A limit that was hit along the way doesn't undo a turn that finished.
  expect(end({ result: result({}), limitRejected: true }).outcome).toBe("completed");
});

test("a lost session is reported as gone", () => {
  const ending = end({ result: result({ subtype: "error_during_execution", is_error: true, errors: ["No conversation found with session ID: x"] }) });
  expect(ending).toMatchObject({ outcome: "error", sessionGone: true });
});

test("a refusal starts over", () => {
  for (const is_error of [true, false]) {
    expect(end({ result: result({ stop_reason: "refusal", is_error }) })).toMatchObject({ outcome: "error", sessionGone: true });
  }
});

test("errors tell the owner what to do", () => {
  const failed = result({ is_error: true, result: "API Error" });
  expect(end({ result: failed, replyError: "authentication_failed" }).error).toContain("/login");
  expect(end({ thrown: "Not logged in · Please run /login" }).error).toContain("/login");
  expect(end({ result: failed, replyError: "model_not_found" }).error).toContain("another model");
  expect(end({ result: failed, replyError: "overloaded" }).error).toContain("few minutes");
  expect(end({ thrown: "getaddrinfo ENOTFOUND api" }).error).toContain("internet");
  expect(end({ stopped: "An API key is in use" }).error).toBe("An API key is in use");
});

test("a crash is an error, without any token it printed", () => {
  const { outcome, error } = end({ thrown: "terminated by signal SIGKILL", stderr: "key sk-ant-abcdefghijkl" });
  expect(outcome).toBe("error");
  expect(error).toContain("stopped unexpectedly");
  expect(error).toContain("SIGKILL");
  expect(error).not.toContain("abcdefghijkl");
});

test("only the owner's plan is accepted", () => {
  expect(planProblem({ apiKeySource: "none", apiProvider: "firstParty" })).toBeNull();
  expect(planProblem({})).toBeNull();
  for (const apiKeySource of ["ANTHROPIC_API_KEY", "apiKeyHelper", "/login managed key"]) {
    expect(planProblem({ apiKeySource })).toBeString();
  }
  expect(planProblem({ apiProvider: "bedrock" })).toBeString();
});

test("usage limits are converted to our units", () => {
  expect(usageLimit({ status: "rejected", rateLimitType: "five_hour", resetsAt: 1_800_000_000, utilization: 1 })).toEqual({
    type: "five_hour", utilization: 1, resetsAt: 1_800_000_000_000, rejected: true, usingOverage: false,
  });
  expect(usageLimit({ status: "allowed", isUsingOverage: true })).toEqual({
    type: "unknown", utilization: null, resetsAt: null, rejected: false, usingOverage: true,
  });
});

test("plan usage is converted to our units", () => {
  expect(planUsage({
    five_hour: { utilization: 42, resets_at: "2027-01-01T00:00:00Z" }, seven_day: { utilization: null, resets_at: null }, seven_day_opus: null,
  })).toEqual([{ type: "five_hour", utilization: 0.42, resetsAt: Date.UTC(2027, 0, 1), rejected: false, usingOverage: false }]);
  expect(planUsage(null)).toEqual([]);
});
