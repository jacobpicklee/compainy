// Cleans up after a turn when the server dies before it can, e.g. in a crash. What
// the agent left running could otherwise take compAIny's port, and the next page
// that connects would hand it the access key.
//
// Runs as its own process: guardian.ts <temp folder> <cache folder>. Its input ends
// when the server is gone. Until then it may be told the pid of Claude Code.
import { rmSync } from "node:fs";
import { stopProcessesOf } from "./processes.ts";

export interface Guardian {
  /** Claude Code is not in the agent's sandbox, so it has to be named. */
  watch(pid: number): void;
  /** The turn cleaned up after itself. */
  dismiss(): void;
}

export function startGuardian(folder: { root: string; cache: string }): Guardian {
  const child = Bun.spawn([process.execPath, import.meta.path, folder.root, folder.cache], {
    stdin: "pipe", stdout: "ignore", stderr: "ignore",
    env: { PATH: "/usr/bin:/bin" },
    // Ctrl-C and closing the terminal reach the server, and must not reach this.
    detached: true,
  });
  child.unref();
  return {
    watch(pid) {
      child.stdin.write(`${pid}\n`);
      child.stdin.flush();
    },
    dismiss: () => child.kill("SIGKILL"),
  };
}

if (import.meta.main) {
  const [root, cache] = process.argv.slice(2);
  if (!root?.startsWith("/private/tmp/compainy-") || !cache) process.exit(1);
  const pid = Number((await Bun.stdin.text()).trim().split("\n").at(-1));
  if (pid > 1) {
    try {
      process.kill(pid, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  await stopProcessesOf(cache);
  rmSync(root, { recursive: true, force: true });
}
