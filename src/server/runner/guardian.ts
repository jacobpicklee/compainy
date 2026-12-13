// Keeps agents' commands from harming the Mac, in a process of its own per turn, so it
// works whatever the server is doing:
// - It stops the commands when they use too much memory, too many processes or the last
//   of the disk. The turn goes on, and the runner tells the agent why.
// - It cleans up after the turn when the server dies. What was left running could
//   otherwise take compAIny's port, and be handed the access key.
//
// guardian.ts <turn folder> <working folder> <limits>. Its input ends when the server is
// gone. Until then it may be told the pid of Claude Code.
import { appendFileSync, existsSync, readdirSync, readFileSync, rmSync, statfsSync, statSync } from "node:fs";
import { basename, dirname, join } from "node:path";
import { biggestOf, stopsFile, verdict, type Limits, type Reason, type Signals, type Stop } from "./limits.ts";
import { measure, memoryIsCritical, processesByTurn, stopProcessesOf, type Measured } from "./processes.ts";

const TURNS = "/private/tmp";
const FOLDER = /^(compainy|cpycheck)-\w{6}$/;
/** Faster than commands fill memory, in bytes per millisecond. One thread manages half of it. */
const FASTEST = 16 * 2 ** 30 / 1_000;
/** After a turn's commands were stopped, macOS takes a moment to notice. */
const SETTLE_MS = 5_000;
/** How long another turn's guardian has before this one does its work. */
const LATE_MS = 2_000;

export interface Guardian {
  /** Claude Code is not in the agent's sandbox, so it has to be named. */
  watch(pid: number): void;
  /** The turn cleaned up after itself. */
  dismiss(): void;
}

export function startGuardian(folder: { root: string }, cwd: string, limits: Limits, onLost: () => void): Guardian {
  let dismissed = false;
  const child = Bun.spawn([process.execPath, "--no-env-file", import.meta.path, folder.root, cwd, JSON.stringify(limits)], {
    // Not where the agent could leave settings for bun.
    cwd: import.meta.dir,
    stdin: "pipe", stdout: "ignore", stderr: "inherit",
    env: { PATH: "/usr/bin:/bin" },
    // Ctrl-C and closing the terminal reach the server, and must not reach this.
    detached: true,
    onExit: () => {
      if (!dismissed) onLost();
    },
  });
  child.unref();
  return {
    watch(pid) {
      child.stdin.write(`${pid}\n`);
      child.stdin.flush();
    },
    dismiss() {
      dismissed = true;
      child.kill("SIGKILL");
    },
  };
}

/** The folders of all turns that are running, of the same kind as this one. */
function turnFolders(root: string): string[] {
  const kind = FOLDER.exec(basename(root))?.[1];
  return readdirSync(TURNS).filter((name) => FOLDER.exec(name)?.[1] === kind).map((name) => join(TURNS, name))
    .filter((root) => existsSync(join(root, "guard")));
}

/** Looks after one turn, and helps with the others. Each `look` returns how long to wait. */
export function createWatch(root: string, cwd: string, limits: Limits) {
  const signals = (): Signals | null =>
    limits.signalsFrom ? (JSON.parse(readFileSync(limits.signalsFrom, "utf8")) as Signals) : null;
  const free = () => {
    const { bavail, bsize } = statfsSync(cwd);
    return signals()?.freeDisk ?? bavail * bsize;
  };
  // An owner whose disk is nearly full already still gets to use agents.
  limits = { ...limits, freeDisk: Math.min(limits.freeDisk, free() / 2) };
  let lastStop = 0;
  let tooMuchSince = 0;
  let diskAt = 0;
  let freeDisk = Infinity;
  let written = 0;
  let before = new Map<number, number>();

  const justStopped = (folders: string[]) => {
    // Remembered, because the turn that was stopped may end and take its notes along.
    for (const folder of folders) lastStop = Math.max(lastStop, statSync(stopsFile(folder), { throwIfNoEntry: false })?.mtimeMs ?? 0);
    return Date.now() - lastStop < SETTLE_MS;
  };

  return async function look(): Promise<number> {
    const folders = turnFolders(root);
    const turns = [...processesByTurn(folders)].map(([folder, pids]) => {
      const processes = measure(pids);
      return { root: folder, all: processes, processes: pids.length, bytes: processes.reduce((sum, { bytes }) => sum + bytes, 0) };
    });
    const own = turns.find((turn) => turn.root === root);

    for (const { pid, written: bytes } of own?.all ?? []) written += Math.max(0, bytes - (before.get(pid) ?? 0));
    before = new Map(own?.all.map(({ pid, written }) => [pid, written]));
    if (Date.now() - diskAt > 1_000) {
      freeDisk = free();
      diskAt = Date.now();
    }

    const all = turns.reduce((sum, turn) => sum + turn.bytes, 0);
    const settling = justStopped(folders);
    const short = !settling && (signals()?.critical ?? memoryIsCritical());
    if (short || all > limits.allBytes) tooMuchSince ||= Date.now();
    else tooMuchSince = 0;
    const late = tooMuchSince > 0 && Date.now() - tooMuchSince > LATE_MS;
    const found = verdict({ mine: root, uses: turns, limits, critical: short, late, disk: { free: freeDisk, written } });
    if (found) {
      await stop(found, turns.find((turn) => turn.root === found.root)!);
      tooMuchSince = diskAt = written = 0;
      before.clear();
      return 0;
    }
    const room = Math.min(limits.turnBytes - (own?.bytes ?? 0), limits.allBytes - all);
    const busy = (own?.processes ?? 0) > limits.processes / 4;
    return Math.min(busy ? 50 : 250, Math.max(25, room / FASTEST));
  };
}

async function stop(found: { root: string; reason: Reason; limit: number }, turn: { all: Measured[]; bytes: number; processes: number }) {
  const note: Stop = {
    at: Date.now(), reason: found.reason, limit: found.limit, bytes: turn.bytes, processes: turn.processes,
    top: biggestOf(turn.all, found.reason === "processes" ? "count" : "bytes"),
  };
  // First the note, so it is there when the command's result reaches the agent.
  try {
    appendFileSync(stopsFile(found.root), `${JSON.stringify(note)}\n`);
  } catch (error) {
    console.error("compAIny: couldn't note why an agent's commands were stopped:", error);
  }
  const left = await stopProcessesOf(found.root);
  if (left.length > 0) console.error(`compAIny: could not stop an agent's processes: ${left.join(", ")}`);
}

if (import.meta.main) {
  const [root = "", cwd = "", limits = ""] = process.argv.slice(2);
  if (dirname(root) !== TURNS || !FOLDER.test(basename(root))) process.exit(1);
  let serverGone = false;
  let claude = 0;
  const reading = (async () => {
    let text = "";
    for await (const chunk of Bun.stdin.stream()) {
      text += new TextDecoder().decode(chunk);
      claude = Number(text.trim().split("\n").at(-1));
    }
    serverGone = true;
  })();
  const look = createWatch(root, cwd, JSON.parse(limits));
  while (!serverGone) await Promise.race([reading, Bun.sleep(await look())]);
  if (claude > 1) {
    try {
      process.kill(claude, "SIGKILL");
    } catch {
      // Already gone.
    }
  }
  await stopProcessesOf(root);
  rmSync(root, { recursive: true, force: true });
}
