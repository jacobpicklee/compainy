// What one turn used. For a resumed session the SDK reports totals for the whole
// session, so the totals it saved before this turn have to be taken off.
import type { ModelUsage } from "@anthropic-ai/claude-agent-sdk";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import type { TurnUsage } from "../../shared/types.ts";

type ModelTotals = Record<string, Pick<
  ModelUsage, "inputTokens" | "outputTokens" | "cacheReadInputTokens" | "cacheCreationInputTokens" | "costUSD"
>>;

export const NO_USAGE: TurnUsage = {
  inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd: 0,
};

export function totalOf(models: ModelTotals | undefined): TurnUsage {
  const total = { ...NO_USAGE };
  for (const model of Object.values(models ?? {})) {
    total.inputTokens += model.inputTokens ?? 0;
    total.outputTokens += model.outputTokens ?? 0;
    total.cacheReadTokens += model.cacheReadInputTokens ?? 0;
    total.cacheWriteTokens += model.cacheCreationInputTokens ?? 0;
    total.estimatedUsd += model.costUSD ?? 0;
  }
  return total;
}

export function difference(after: TurnUsage, before: TurnUsage): TurnUsage {
  const less = (key: keyof TurnUsage) => Math.max(0, after[key] - before[key]);
  return {
    inputTokens: less("inputTokens"),
    outputTokens: less("outputTokens"),
    cacheReadTokens: less("cacheReadTokens"),
    cacheWriteTokens: less("cacheWriteTokens"),
    estimatedUsd: less("estimatedUsd"),
  };
}

/** The totals Claude Code saved when the session last ended. Zero when there are none. */
export function savedTotals(configDir: string, sessionId: string | null): TurnUsage {
  if (!sessionId || !/^[\w-]+$/.test(sessionId)) return NO_USAGE;
  const projects = join(configDir, "projects");
  try {
    for (const project of readdirSync(projects)) {
      let text: string;
      try {
        text = readFileSync(join(projects, project, `${sessionId}.jsonl`), "utf8");
      } catch {
        continue;
      }
      return lastSavedTotals(text);
    }
  } catch {
    // No sessions yet.
  }
  return NO_USAGE;
}

export function lastSavedTotals(transcript: string): TurnUsage {
  for (const line of transcript.split("\n").reverse()) {
    if (!line.startsWith('{"type":"cost-state"')) continue;
    try {
      return totalOf(JSON.parse(line).modelUsage);
    } catch {
      // Cut off while being written; use the one before.
    }
  }
  return NO_USAGE;
}

/**
 * Adds up the replies as they stream in, for a turn that ends without a result.
 * A reply arrives in several messages with the same id, and the counts repeat.
 */
export class RunningUsage {
  private replies = new Map<string, TurnUsage>();

  add(id: string, usage: {
    input_tokens?: number | null; output_tokens?: number | null;
    cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null;
  }): void {
    this.replies.set(id, {
      inputTokens: usage.input_tokens ?? 0,
      outputTokens: usage.output_tokens ?? 0,
      cacheReadTokens: usage.cache_read_input_tokens ?? 0,
      cacheWriteTokens: usage.cache_creation_input_tokens ?? 0,
      estimatedUsd: 0,
    });
  }

  total(): TurnUsage {
    const total = { ...NO_USAGE };
    for (const reply of this.replies.values()) {
      for (const key of Object.keys(total) as (keyof TurnUsage)[]) total[key] += reply[key];
    }
    return total;
  }
}
