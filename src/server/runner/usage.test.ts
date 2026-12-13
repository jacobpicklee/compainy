import { expect, test } from "bun:test";
import { difference, lastSavedTotals, NO_USAGE, RunningUsage, savedTotals, totalOf } from "./usage.ts";

const model = (n: number) => ({
  inputTokens: n, outputTokens: n * 2, cacheReadInputTokens: n * 3, cacheCreationInputTokens: n * 4, costUSD: n / 100,
});
const saved = (n: number) => JSON.stringify({ type: "cost-state", modelUsage: { a: model(n) } });

test("a resumed turn counts only what it added", () => {
  const before = lastSavedTotals([saved(1), '{"type":"user"}', saved(10), '{"type":"cost-state","modelU'].join("\n"));
  expect(before.inputTokens).toBe(10);
  expect(difference(totalOf({ a: model(12), b: model(1) }), before)).toEqual({
    inputTokens: 3, outputTokens: 6, cacheReadTokens: 9, cacheWriteTokens: 12, estimatedUsd: expect.closeTo(0.03),
  });
});

test("a session without saved totals starts at zero", () => {
  expect(lastSavedTotals("")).toEqual(NO_USAGE);
  expect(savedTotals("/nowhere", "abc")).toEqual(NO_USAGE);
  expect(savedTotals("/nowhere", "../../etc/passwd")).toEqual(NO_USAGE);
});

test("running usage counts each reply once", () => {
  const usage = new RunningUsage();
  usage.add("m1", { input_tokens: 5, output_tokens: 1 });
  usage.add("m1", { input_tokens: 5, output_tokens: 7 });
  usage.add("m2", { input_tokens: 1, output_tokens: 1, cache_read_input_tokens: 9 });
  expect(usage.total()).toEqual({ ...NO_USAGE, inputTokens: 6, outputTokens: 8, cacheReadTokens: 9 });
});
