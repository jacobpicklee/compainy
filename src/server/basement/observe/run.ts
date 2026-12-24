// Runs one of macOS's own commands to look something up: at low priority, with a time limit,
// and only so much output. What it started goes with it when it's stopped.

export interface Answer {
  /** Null when it was stopped because it took too long. */
  code: number | null;
  out: string;
  error: string;
}
export type Run = (command: string[], options?: { timeout?: number; env?: Record<string, string> }) => Promise<Answer>;

const MOST = 4 * 1024 ** 2;

/** Stops everything it still runs when `signal` says so. */
export function runner(signal: AbortSignal): Run {
  return async (command, { timeout = 10_000, env = {} } = {}) => {
    if (signal.aborted) return { code: null, out: "", error: "" };
    // In a group of its own (detached), so that what it starts can be stopped too.
    const child = Bun.spawn(["/usr/sbin/taskpolicy", "-b", ...command], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "pipe",
      detached: true,
      // Nothing of the server's own environment, which can have secrets.
      env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin:/opt/homebrew/bin:/usr/local/bin", LC_ALL: "C", HOME: process.env.HOME ?? "", ...env },
    });
    let stopped = false;
    let give: () => void = () => {};
    const over = new Promise<void>((resolve) => (give = resolve));
    const stop = () => {
      stopped = true;
      try {
        process.kill(-child.pid, "SIGKILL");
      } catch {
        // Already gone.
      }
      give();
    };
    const timer = setTimeout(stop, timeout);
    signal.addEventListener("abort", stop);
    try {
      const texts = Promise.all([read(child.stdout), read(child.stderr), child.exited]);
      const result = await Promise.race([texts, over]);
      if (!result || stopped) return { code: null, out: "", error: "" };
      return { code: result[2], out: result[0], error: result[1] };
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", stop);
    }
  };
}

async function read(stream: ReadableStream<Uint8Array>): Promise<string> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  // Reads on after the limit, or the command would wait for ever.
  for await (const chunk of stream) {
    if (size < MOST) chunks.push(chunk.subarray(0, MOST - size));
    size += chunk.length;
  }
  return Buffer.concat(chunks).toString("utf8");
}

/** What a source throws when it can't look, with why in words for the owner. */
export class Unavailable extends Error {}

/** The output of a command, or `Unavailable`. */
export async function ask(run: Run, command: string[], options?: Parameters<Run>[1]): Promise<string> {
  const { code, out, error } = await run(command, options);
  const name = command[0]!.split("/").at(-1);
  if (code === null) throw new Unavailable(`${name} took too long. It may be waiting for a permission.`);
  if (code !== 0 && !out) throw new Unavailable(`${name} failed: ${error.trim().split("\n")[0]?.slice(0, 200) || `code ${code}`}`);
  return out;
}
