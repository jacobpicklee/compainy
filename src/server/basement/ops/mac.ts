// The real Mac behind the actions. Tests use a pretend one instead.
import { existsSync, readFileSync, renameSync, mkdirSync, statfsSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { measure } from "../../runner/processes.ts";
import type { MacHelper } from "../helper/index.ts";
import type { AppFinder, Storage, Walker } from "../storage/index.ts";
import type { Cage } from "./cage.ts";
import { loginItems } from "./login.ts";
import { first, type LockState, type LockStore } from "./sudo.ts";
import { processInfo, runningPaths } from "./system.ts";
import type { Mac, Ran } from "./types.ts";

const MAX_OUTPUT = 4 << 20;
const PATH = "/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin";

/** Runs a program without a shell and without any input. Its own programs may outlive it, so they aren't waited for. */
export async function runCommand(command: string[], { timeoutMs = 30_000, env = {}, background = false }: { timeoutMs?: number; env?: Record<string, string>; background?: boolean } = {}): Promise<Ran> {
  // In English, because what it says is read.
  const child = Bun.spawn(background ? ["/usr/sbin/taskpolicy", "-b", ...command] : command, {
    cwd: "/",
    env: { HOME: process.env.HOME ?? "", PATH, LC_ALL: "en_US.UTF-8", ...env },
    stdin: "ignore",
    stdout: "pipe",
    stderr: "pipe",
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<Ran>((resolve) => {
    timer = setTimeout(() => {
      child.kill("SIGTERM");
      setTimeout(() => child.kill("SIGKILL"), 2_000).unref();
      resolve({ exitCode: -1, stdout: "", stderr: "" });
    }, timeoutMs);
  });
  const text = async (stream: ReadableStream<Uint8Array>) => Buffer.from(await first(stream, MAX_OUTPUT)).toString("utf8");
  const ended = Promise.all([child.exited, text(child.stdout), text(child.stderr)]).then(([exitCode, stdout, stderr]): Ran => ({ exitCode, stdout, stderr }));
  try {
    return await Promise.race([ended, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Where command line tools usually are. Not `/usr/bin/pip3`: without the developer tools it opens a window. */
export function findTool(name: string, home: string): string | null {
  const more: Record<string, string[]> = {
    go: ["/usr/local/go/bin/go"],
    bun: [join(home, ".bun/bin/bun")],
    uv: [join(home, ".local/bin/uv"), join(home, ".cargo/bin/uv")],
  };
  return [`/opt/homebrew/bin/${name}`, `/usr/local/bin/${name}`, ...(more[name] ?? [])].find((path) => existsSync(path)) ?? null;
}

/** Keeps the count of wrong passwords in a file. */
export function lockFile(path: string): LockStore {
  return {
    load() {
      if (!existsSync(path)) return null;
      const { wrong, lockedUntil } = JSON.parse(readFileSync(path, "utf8")) as LockState;
      if (!Number.isInteger(wrong) || !(lockedUntil === null || Number.isFinite(lockedUntil))) throw new Error("The count of wrong passwords can't be read.");
      return { wrong, lockedUntil };
    },
    save(state) {
      mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
      writeFileSync(`${path}.new`, JSON.stringify(state), { mode: 0o600 });
      renameSync(`${path}.new`, path);
    },
  };
}

export const realMac = (parts: {
  home: string;
  data: string;
  library: string;
  helper: MacHelper;
  walker: Walker;
  cage: Cage;
  finder: AppFinder;
  storage: Storage;
  guarded: Mac["guarded"];
  building: Mac["building"];
}): Mac => ({
  home: parts.home,
  data: parts.data,
  library: parts.library,
  helper: parts.helper,
  walker: parts.walker,
  cage: parts.cage,
  login: loginItems,
  guarded: parts.guarded,
  building: parts.building,
  uid: process.getuid!(),
  root: 0,
  run: runCommand,
  process: processInfo,
  signal: (pid, signal) => void process.kill(pid, `SIG${signal}`),
  running: runningPaths,
  footprint: (pid) => measure([pid])[0]?.bytes ?? null,
  freeBytes: () => {
    const { bavail, bsize } = statfsSync(parts.home);
    return bavail * bsize;
  },
  tool: (name) => findTool(name, parts.home),
  apps: () => parts.finder.all(),
  leftovers: parts.storage.leftovers,
  scanned: parts.storage.items,
  now: Date.now,
  pollMs: 100,
});
