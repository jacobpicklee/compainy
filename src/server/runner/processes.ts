// Finds and stops whatever an agent's commands left running, such as a dev
// server. A process can leave its parent and its group, but never its sandbox,
// and each turn's sandbox is the only one that may write to that turn's folder.
import { dlopen, FFIType, ptr } from "bun:ffi";
import { lstatSync, mkdirSync, rmSync } from "node:fs";
import { dirname } from "node:path";

const FILTER_PATH = 1;
const NO_REPORT = 0x40000000;

/**
 * True when the process is sandboxed by the turn that owns `cache`: it may write
 * there but not in the folder above. Both must exist for macOS to answer.
 */
type Owns = (pid: number, cache: string) => boolean;

function loadSandboxCheck(): Owns {
  const { symbols } = dlopen("/usr/lib/libSystem.B.dylib", {
    sandbox_check: {
      // The path is a variadic argument, which arm64 macOS passes on the stack:
      // the unused ones fill the registers.
      args: [
        FFIType.i32, FFIType.ptr, FFIType.i32,
        FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.u64, FFIType.ptr,
      ],
      returns: FFIType.i32,
    },
  });
  const operation = Buffer.from("file-write-data\0");
  const allows = (pid: number, path: string) => {
    const text = Buffer.from(`${path}\0`);
    // Intel passes variadic arguments like any other, so the path goes in both places.
    const address = ptr(text);
    return symbols.sandbox_check(
      pid, ptr(operation), FILTER_PATH | NO_REPORT, BigInt(address), 0n, 0n, 0n, 0n, address,
    ) === 0;
  };
  return (pid, cache) => allows(pid, cache) && !allows(pid, dirname(cache));
}

let owns: Owns | null = null;

export function processesOf(cache: string): number[] {
  owns ??= loadSandboxCheck();
  ensureFolder(cache);
  const list = Bun.spawnSync(["/bin/ps", "-axo", "pid=,uid="]).stdout.toString();
  const me = process.getuid?.();
  const found: number[] = [];
  for (const line of list.split("\n")) {
    const [pid, uid] = line.trim().split(/\s+/).map(Number);
    if (pid && uid === me && pid !== process.pid && owns(pid, cache)) found.push(pid);
  }
  return found;
}

/** Kills until nothing is left. Returns the processes that would not go. */
export async function stopProcessesOf(cache: string): Promise<number[]> {
  let left: number[] = [];
  let quiet = 0;
  for (let round = 0; round < 40 && quiet < 2; round++) {
    left = processesOf(cache);
    quiet = left.length === 0 ? quiet + 1 : 0;
    for (const pid of left) {
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    if (quiet < 2) await Bun.sleep(25);
  }
  return left;
}

/** The agent may delete its cache folder or put a link there. */
function ensureFolder(path: string): void {
  try {
    if (lstatSync(path).isDirectory()) return;
    rmSync(path, { force: true });
  } catch {
    // Not there.
  }
  mkdirSync(path, { recursive: true });
}
