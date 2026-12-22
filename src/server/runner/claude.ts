// Runs one turn of a real Claude agent on the owner's plan, using the Claude Agent
// SDK. What the agent may do is decided in guard.ts and sandbox.ts.
import {
  createSdkMcpServer, query, tool,
  type HookCallback, type Options, type Query, type SDKMessage, type SDKUserMessage,
} from "@anthropic-ai/claude-agent-sdk";
import { spawn, type ChildProcess } from "node:child_process";
import { readFileSync, realpathSync } from "node:fs";
import { totalmem } from "node:os";
import { describeTool } from "./activity.ts";
import { childEnvironment, claudeConfigDir } from "./environment.ts";
import { startGuardian, type Guardian } from "./guardian.ts";
import { BUILT_IN, decide, OFFICE, officeName } from "./guard.ts";
import { commandCheck, installGuard } from "./localhost.ts";
import { agentMessage, limitsFor, MAX_STOPS, ownerMessage, stopsFile, type Limits, type Stop } from "./limits.ts";
import { endingOf, planProblem, planUsage, usageLimit, type Evidence } from "./outcome.ts";
import { measure, processesOf, stopProcessesOf } from "./processes.ts";
import { extraPathProblem, sandboxFor, sandboxProblem } from "./sandbox.ts";
import { createTurnFolder, type Kind, type TurnFolder } from "./turn-folder.ts";
import type { AgentRunner, OfficeTool, RunRequest, RunResult } from "./types.ts";
import { difference, NO_USAGE, RunningUsage, savedTotals, totalOf } from "./usage.ts";

/** How long Claude Code gets to save the session and exit once the turn is over. */
const EXIT_GRACE_MS = 6_000;

export interface RunnerHooks {
  /** Only for command.ts and offline-check.ts, which talk to a fake model instead of the plan. */
  fakeModel?: { env: Record<string, string>; /** Refuse its API key, like a real one. */ checkPlan?: boolean };
  /** Only for checks, which may not use much memory. */
  limits?: Partial<Limits>;
  /** Only for checks, which may not count as the company's own turns. */
  kind?: Kind;
  onStop?(stop: Stop): void;
}

export function createRunner(hooks: RunnerHooks): Pick<AgentRunner, "run"> {
  return {
    async run(request) {
      try {
        return await runTurn(request, hooks);
      } catch (error) {
        // Nothing above should throw; if it does, the engine still gets an answer.
        return {
          outcome: request.signal.aborted ? "aborted" : "error",
          error: request.signal.aborted ? null : `The turn could not run: ${messageOf(error)}`,
          sessionId: request.resumeSessionId,
          finalText: null,
          usage: NO_USAGE,
        };
      }
    },
  };
}

async function runTurn(original: RunRequest, hooks: RunnerHooks): Promise<RunResult> {
  const notStarted = (outcome: "aborted" | "error", error: string | null): RunResult => ({
    outcome, error, sessionId: original.resumeSessionId, finalText: null, usage: NO_USAGE,
  });
  if (original.signal.aborted) return notStarted("aborted", null);

  let cwd: string;
  try {
    cwd = realpathSync(original.cwd);
  } catch {
    return notStarted("error", "The agent's working folder no longer exists. Retry the card to set it up again.");
  }
  const request = { ...original, cwd };
  const pathProblem = extraPathProblem(request);
  if (pathProblem) return notStarted("error", pathProblem);
  const runsCommands = BUILT_IN[request.access].includes("Bash");
  if (runsCommands) {
    const problem = sandboxProblem();
    if (problem) return notStarted("error", problem);
  }

  const folder = createTurnFolder(hooks.kind);
  const lost = new AbortController();
  const limits = { ...limitsFor(totalmem(), request.concurrentTurns, request.turnMemoryGb), ...hooks.limits };
  const guardian = startGuardian(folder, cwd, limits, () => lost.abort());
  try {
    // Fails here, before the turn, if leftover commands could not be found later, or if
    // something of the owner's would be taken for one and stopped.
    if (runsCommands) {
      const strangers = measure(processesOf(folder.root)).map(({ name }) => name);
      if (strangers.length > 0) throw new Error(`compAIny can't tell agents' commands apart from ${strangers.join(", ")} on this Mac.`);
      installGuard(folder, request.localPorts);
    }
    return await converse(request, folder, guardian, lost.signal, hooks);
  } finally {
    const left = runsCommands ? await stopProcessesOf(folder.root) : [];
    if (left.length > 0) console.error(`compAIny: could not stop processes left by an agent: ${left.join(", ")}`);
    folder.remove();
    guardian.dismiss();
  }
}

async function converse(
  request: RunRequest, folder: TurnFolder, guardian: Guardian, guardianLost: AbortSignal, hooks: RunnerHooks,
): Promise<RunResult> {
  const env = { ...childEnvironment(process.env, folder, [...request.readPaths, ...request.writePaths]), ...hooks.fakeModel?.env };
  const configDir = claudeConfigDir(env);
  const before = savedTotals(configDir, request.resumeSessionId);
  const running = new RunningUsage();
  const evidence: Evidence = {
    aborted: false, stopped: null, result: null, replyError: null, limitRejected: false, thrown: null, stderr: "",
  };
  const checkPlan = !hooks.fakeModel || hooks.fakeModel.checkPlan === true;
  let sessionId = request.resumeSessionId;
  let lastText: string | null = null;
  let child: ChildProcess | null = null;
  let over = false;

  const tell = (state: Parameters<RunRequest["onActivity"]>[0], detail: string | null) => {
    if (!over) safely(() => request.onActivity(state, detail));
  };
  const controller = new AbortController();
  const stop = (reason: string) => {
    evidence.stopped ??= reason;
    controller.abort();
  };

  const onLost = () => stop("The process that keeps agents' commands from using up this Mac's memory stopped, so the turn was ended. Retrying usually helps.");
  guardianLost.addEventListener("abort", onLost, { once: true });
  if (guardianLost.aborted) onLost();
  /** News for the agent when its commands were stopped. Too often, and the turn ends. */
  let told = 0;
  const stopsNews = (): string | null => {
    const stops = stopsOf(folder);
    const news = stops.slice(told);
    told = stops.length;
    if (news.length === 0) return null;
    for (const item of news) hooks.onStop?.(item);
    if (stops.length >= MAX_STOPS) stop(ownerMessage(stops.at(-1)!));
    return news.map((item) => agentMessage(item, Math.max(1, MAX_STOPS - stops.length))).join("\n\n");
  };

  const options: Options = {
    ...turnOptions(request, folder, tell, stopsNews),
    env,
    abortController: controller,
    stderr: (text) => {
      evidence.stderr = (evidence.stderr + withoutNotices(text)).slice(-4_000);
    },
    spawnClaudeCodeProcess: ({ command, args, cwd, env, signal }) => {
      const started = spawn(command, args, {
        cwd, env: env as NodeJS.ProcessEnv, signal, stdio: ["pipe", "pipe", "pipe"],
      });
      started.stderr.on("data", (data: Buffer) => options.stderr?.(data.toString()));
      child = started;
      if (started.pid) guardian.watch(started.pid);
      return started;
    },
  };

  const conversation = Promise.withResolvers<Query>();
  /** Holds the prompt back until we know the plan is paying for it. */
  async function* prompt(): AsyncGenerator<SDKUserMessage> {
    const started = await conversation.promise;
    const { account } = await started.initializationResult();
    const problem = checkPlan ? planProblem(account) : null;
    if (problem) return stop(problem);
    if (!hooks.fakeModel) await Promise.race([reportPlanUsage(started, request), Bun.sleep(3_000)]);
    yield { type: "user", message: { role: "user", content: request.prompt }, parent_tool_use_id: null };
  }

  const onMessage = (message: SDKMessage) => {
    if ("session_id" in message && message.session_id && message.session_id !== sessionId && message.type !== "result") {
      sessionId = message.session_id;
      safely(() => request.onSession(message.session_id!));
    }
    switch (message.type) {
      case "system":
        if (message.subtype !== "init") return;
        if (checkPlan) {
          const problem = planProblem(message);
          if (problem) return stop(problem);
        }
        return tell("thinking", null);
      case "assistant": {
        if (message.parent_tool_use_id) return;
        evidence.replyError = message.error ?? null;
        running.add(message.message.id, message.message.usage);
        const text = message.message.content
          .map((block) => (block.type === "text" ? block.text : "")).join("").trim();
        if (text && !message.error) lastText = text;
        return;
      }
      case "user":
        return tell("thinking", null);
      case "rate_limit_event": {
        const limit = usageLimit(message.rate_limit_info);
        if (limit.rejected && !limit.usingOverage) evidence.limitRejected = true;
        return safely(() => request.onUsageLimit(limit));
      }
      case "result":
        evidence.result = message;
        return;
    }
  };

  const reading = (async () => {
    try {
      const started = query({ prompt: prompt(), options });
      conversation.resolve(started);
      for await (const message of started) onMessage(message);
    } catch (error) {
      // After a result, the SDK may still report how the process ended.
      if (!evidence.result) evidence.thrown = messageOf(error);
    }
  })();

  const onAbort = () => {
    // A turn that had already finished stays finished.
    if (!evidence.result) evidence.aborted = true;
    controller.abort();
  };
  request.signal.addEventListener("abort", onAbort, { once: true });
  if (request.signal.aborted) onAbort();
  try {
    await Promise.race([reading, isOver(controller.signal, () => evidence.result !== null)]);
    await Promise.race([reading, Bun.sleep(EXIT_GRACE_MS)]);
  } finally {
    over = true;
    request.signal.removeEventListener("abort", onAbort);
    controller.abort();
    kill(child);
  }

  const ending = endingOf(evidence);
  if (ending.outcome === "rate_limited" && !evidence.limitRejected) {
    // The API refused without saying which limit, and the engine still has to pause.
    safely(() => request.onUsageLimit({
      type: "unknown", utilization: null, resetsAt: null, rejected: true, usingOverage: false,
    }));
  }
  const after = evidence.result ? totalOf(evidence.result.modelUsage) : savedTotals(configDir, sessionId);
  const measured = difference(after, before);
  return {
    outcome: ending.outcome,
    error: ending.error,
    sessionId: ending.sessionGone ? null : sessionId,
    finalText: ending.outcome === "completed" && evidence.result?.subtype === "success"
      ? evidence.result.result || lastText
      : lastText,
    usage: measured.inputTokens + measured.outputTokens > 0 ? measured : running.total(),
  };
}

/**
 * The events during a turn say how much of a limit is used only once it is nearly
 * gone, and the engine pauses before that. The call is marked experimental, so a
 * turn goes on without it when it fails.
 */
async function reportPlanUsage(conversation: Query, request: RunRequest): Promise<void> {
  try {
    const usage = await conversation.usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET({ skipBehaviors: true });
    for (const limit of planUsage(usage.rate_limits)) safely(() => request.onUsageLimit(limit));
  } catch {
    // The events remain.
  }
}

/** Everything about a turn that does not depend on how it is going. */
function turnOptions(
  request: RunRequest, folder: TurnFolder, tell: RunRequest["onActivity"], stopsNews: () => string | null,
): Options {
  const builtIn = BUILT_IN[request.access];
  const officeTools = request.tools.map((item) => item.name);
  const turn = { cwd: request.cwd, access: request.access, readPaths: request.readPaths, officeTools };

  const beforeTool: HookCallback = async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const given = (input.tool_input ?? {}) as Record<string, unknown>;
    const decision = decide(turn, input.tool_name, given);
    if (decision.allow && input.tool_name === "Bash") decision.input = { ...given, command: commandCheck(folder) + String(given.command) };
    if (decision.allow) {
      const line = describeTool(request.cwd, input.tool_name, given);
      tell(line.state, line.detail);
    }
    return {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        permissionDecision: decision.allow ? "allow" : "deny",
        ...(decision.allow ? { updatedInput: decision.input } : { permissionDecisionReason: decision.reason }),
      },
    };
  };

  const afterTool: HookCallback = async (input) => {
    const event = input.hook_event_name;
    const additionalContext = event === "PostToolUse" || event === "PostToolUseFailure" ? stopsNews() : null;
    return additionalContext ? { hookSpecificOutput: { hookEventName: event as "PostToolUse", additionalContext } } : {};
  };

  return {
    cwd: request.cwd,
    model: request.model,
    effort: request.effort,
    // Without this, a resumed session keeps the prompt it started with.
    systemPrompt: { type: "custom", prompt: request.systemPrompt, snapshot: false },
    ...(request.resumeSessionId ? { resume: request.resumeSessionId } : {}),
    maxTurns: request.maxTurns,
    maxBudgetUsd: request.maxBudgetUsd,
    // The prompt quotes cards and colleagues: "@file" and "/command" in it are just text.
    verbatimPrompts: true,

    settingSources: [],
    strictMcpConfig: true,
    skills: [],
    plugins: [],
    settingsDelivery: "initialize",
    settings: {
      autoMemoryEnabled: false,
      includeGitInstructions: false,
      attribution: { commit: "", pr: "" },
      permissions: { blockWritesOutsideWorkingDirectories: true },
    },

    tools: builtIn,
    allowedTools: [...builtIn, ...officeTools.map(officeName)],
    mcpServers: officeTools.length > 0 ? { [OFFICE]: officeServer(request.tools) } : {},
    permissionMode: "dontAsk",
    permissionPrompts: "none",
    hooks: { PreToolUse: [{ hooks: [beforeTool], onFailure: "block" }], PostToolUse: [{ hooks: [afterTool] }], PostToolUseFailure: [{ hooks: [afterTool] }] },
    ...(builtIn.includes("Bash") ? { sandbox: sandboxFor(request, folder) } : {}),
  };
}

/** Written by the guardian, where commands can't. */
function stopsOf(folder: TurnFolder): Stop[] {
  try {
    return readFileSync(stopsFile(folder.root), "utf8").trim().split("\n").map((line) => JSON.parse(line) as Stop);
  } catch {
    return [];
  }
}

function officeServer(tools: OfficeTool[]) {
  return createSdkMcpServer({
    name: OFFICE,
    alwaysLoad: true,
    tools: tools.map((item) =>
      tool(item.name, item.description, item.input, async (input) => {
        try {
          return { content: [{ type: "text" as const, text: await item.handler(input as never) }] };
        } catch (error) {
          return { isError: true, content: [{ type: "text" as const, text: messageOf(error) }] };
        }
      }),
    ),
  });
}

/** Resolves when the turn was stopped, or its result is in. */
async function isOver(signal: AbortSignal, hasResult: () => boolean): Promise<void> {
  while (!signal.aborted && !hasResult()) await Bun.sleep(100);
}

/** Claude Code announces on every start that the sandbox hides credentials. */
function withoutNotices(text: string): string {
  return text.includes("Sandboxed commands can’t read") ? "" : text;
}

function kill(child: ChildProcess | null): void {
  if (child && child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
}

function safely(callback: () => void): void {
  try {
    callback();
  } catch (error) {
    console.error("compAIny: a runner callback failed:", error);
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}
