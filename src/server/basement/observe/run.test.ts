import { expect, test } from "bun:test";
import { ask, runner } from "./run.ts";

const run = runner(new AbortController().signal);

test("a command's output comes back, without the server's environment", async () => {
  process.env.BASEMENT_SECRET = "x";
  expect(await run(["/bin/sh", "-c", "echo out; echo error >&2; echo $BASEMENT_SECRET; exit 3"])).toEqual({ code: 3, out: "out\n\n", error: "error\n" });
  delete process.env.BASEMENT_SECRET;
  expect(ask(run, ["/bin/sh", "-c", "echo no way >&2; exit 1"])).rejects.toThrow("sh failed: no way");
});

test("what takes too long is stopped, with what it started", async () => {
  const started = performance.now();
  expect((await run(["/bin/sh", "-c", "sleep 30 & sleep 30"], { timeout: 200 })).code).toBeNull();
  expect(performance.now() - started).toBeLessThan(5000);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), 100);
  expect((await runner(stop.signal)(["/bin/sleep", "30"])).code).toBeNull();
});
