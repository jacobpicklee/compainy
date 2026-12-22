// A stand-in for the model API, so the real Claude Code binary can be made to
// issue exact tool calls without using the owner's plan. For command.ts and the checks.

export type Step =
  | { tool: string; input: Record<string, unknown> }
  | { tools: { tool: string; input: Record<string, unknown> }[] }
  | { text: string }
  | { refusal: true }
  | { status: number; body: unknown; headers?: Record<string, string> }
  | { hang: true };

export interface MockModel {
  url: string;
  /** Every request body sent to the model, oldest first. */
  requests: any[];
  /** Text of every tool result sent back to the model, oldest first. */
  results(): string[];
  /** The latest of them, and whether the tool failed. */
  lastResult(): { text: string; isError: boolean } | null;
  stop(): void;
}

export function startMockModel(steps: Step[]): MockModel {
  const requests: any[] = [];
  let next = 0;
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    idleTimeout: 0,
    async fetch(req) {
      const path = new URL(req.url).pathname;
      if (path !== "/v1/messages") return Response.json({ input_tokens: 10 });
      const body: any = await req.json();
      requests.push(body);
      const step: Step = steps[next++] ?? { text: "done" };
      if ("hang" in step) return new Promise<Response>(() => {});
      if ("status" in step) {
        return Response.json(step.body, { status: step.status, headers: step.headers });
      }
      return new Response(sse(body.model, step, next), {
        headers: { "content-type": "text/event-stream" },
      });
    },
  });
  return {
    url: `http://127.0.0.1:${server.port}`,
    requests,
    results: () => toolResults(requests.at(-1)).map(({ text }) => text),
    lastResult: () => toolResults(requests.at(-1)).at(-1) ?? null,
    stop: () => void server.stop(true),
  };
}

function toolResults(body: any): { text: string; isError: boolean }[] {
  const out: { text: string; isError: boolean }[] = [];
  for (const message of body?.messages ?? []) {
    if (!Array.isArray(message.content)) continue;
    for (const block of message.content) {
      if (block.type !== "tool_result") continue;
      const text = typeof block.content === "string"
        ? block.content
        : (block.content ?? []).map((part: any) => part.text ?? `[${part.type}]`).join("\n");
      out.push({ text, isError: block.is_error === true });
    }
  }
  return out;
}

function sse(model: string, step: Step, n: number): string {
  const events: [string, unknown][] = [];
  const usage = {
    input_tokens: 100,
    output_tokens: 1,
    cache_read_input_tokens: 20,
    cache_creation_input_tokens: 30,
  };
  events.push([
    "message_start",
    {
      type: "message_start",
      message: {
        id: `msg_${crypto.randomUUID()}`, type: "message", role: "assistant", model,
        content: [], stop_reason: null, stop_sequence: null, usage,
      },
    },
  ]);
  const calls = "tools" in step ? step.tools : "tool" in step ? [step] : [];
  calls.forEach((call, index) => {
    events.push(["content_block_start", {
      type: "content_block_start", index,
      content_block: { type: "tool_use", id: `toolu_${n}_${index}_${crypto.randomUUID().slice(0, 8)}`, name: call.tool, input: {} },
    }]);
    events.push(["content_block_delta", {
      type: "content_block_delta", index,
      delta: { type: "input_json_delta", partial_json: JSON.stringify(call.input) },
    }]);
    events.push(["content_block_stop", { type: "content_block_stop", index }]);
  });
  if ("text" in step) {
    events.push(["content_block_start", { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }]);
    events.push(["content_block_delta", { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: step.text } }]);
    events.push(["content_block_stop", { type: "content_block_stop", index: 0 }]);
  }
  const stop = calls.length ? "tool_use" : "refusal" in step ? "refusal" : "end_turn";
  events.push(["message_delta", {
    type: "message_delta",
    delta: { stop_reason: stop, stop_sequence: null },
    usage: { ...usage, output_tokens: 50 },
  }]);
  events.push(["message_stop", { type: "message_stop" }]);
  return events.map(([event, data]) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`).join("");
}
