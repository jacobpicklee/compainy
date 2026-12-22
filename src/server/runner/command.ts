// Runs a command of the owner's, such as the company's check, just as an agent's commands run:
// the same sandbox, limits and clean-up. Only Claude Code can start that sandbox, and it wants a
// model that asks for the command. Here that is a script, so this uses nothing of the plan.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRunner, type RunnerHooks } from "./claude.ts";
import { whatHappened } from "./limits.ts";
import { startMockModel } from "./mock-model.ts";
import type { CommandRequest, CommandResult } from "./types.ts";

/** The most that Claude Code allows one command; see environment.ts. */
const COMMAND_MS = 30 * 60_000;
/** The end of the output says what went wrong, and Claude Code would cut a long one in the middle. */
const OUTPUT_BYTES = 12_000;

export async function runCommand({ command, ...request }: CommandRequest, hooks: Pick<RunnerHooks, "kind" | "limits"> = {}): Promise<CommandResult> {
  const config = mkdtempSync(join(tmpdir(), "compainy-command-"));
  // On lines of its own, so that a comment at the end of the command can't swallow the rest.
  const script = `(\n${command}\n) > "$TMPDIR/output" 2>&1 < /dev/null; code=$?; tail -c ${OUTPUT_BYTES} "$TMPDIR/output"; exit $code`;
  const model = startMockModel([{ tool: "Bash", input: { command: script, timeout: COMMAND_MS } }]);
  const stopped: string[] = [];
  const runner = createRunner({
    ...hooks,
    fakeModel: { env: { ANTHROPIC_API_KEY: "none", ANTHROPIC_BASE_URL: model.url, CLAUDE_CONFIG_DIR: config } },
    onStop: (stop) => stopped.push(whatHappened(stop)),
  });
  try {
    const { outcome, error } = await runner.run({
      ...request,
      role: "qa", access: "test", model: "command", effort: "low", systemPrompt: "Run the command.", prompt: "Run the command.",
      resumeSessionId: null, tools: [], maxTurns: 5, maxBudgetUsd: 100,
      onSession() {}, onActivity() {}, onUsageLimit() {},
    });
    if (outcome === "aborted") return { outcome: "aborted", output: "" };
    const result = model.lastResult();
    if (outcome !== "completed" || !result) return { outcome: "error", output: error ?? "Claude Code didn't run the command." };
    return { outcome: result.isError ? "failed" : "passed", output: [result.text.trim(), ...stopped].filter(Boolean).join("\n\n") };
  } finally {
    model.stop();
    rmSync(config, { recursive: true, force: true });
  }
}
