// Finds, measures and stops what agents' commands started, such as a dev server. A
// process can leave its parent and its group, but never its sandbox, and each turn's
// sandbox is the only one that may read that turn's `guard` folder but not the folder it is in.
// Asks macOS directly: starting a program like `ps` can fail just when this matters.
import { dlopen, FFIType as T, ptr } from "bun:ffi";
import { join } from "node:path";

const FILTER_PATH = 1;
const NO_REPORT = 0x40000000;
const PROC_UID_ONLY = 4;
const RUSAGE_INFO_V4 = 4;
// Where things are in macOS's rusage_info_v4, in 8-byte steps.
const FOOTPRINT = 9, LOGICAL_WRITES = 29;

export interface Measured {
  pid: number;
  name: string;
  /** Physical footprint: includes what macOS compressed or swapped out, unlike RSS. */
  bytes: number;
  /** Written to files since the process started. */
  written: number;
}

/** What is called in macOS's own library, here and by the basement (src/server/basement/observe/). */
const openLibSystem = () =>
  dlopen("/usr/lib/libSystem.B.dylib", {
    sandbox_check: {
      // The path is a variadic argument, which arm64 macOS passes on the stack:
      // the unused ones fill the registers.
      args: [T.i32, T.ptr, T.i32, T.u64, T.u64, T.u64, T.u64, T.u64, T.ptr],
      returns: T.i32,
    },
    proc_listpids: { args: [T.u32, T.u32, T.ptr, T.i32], returns: T.i32 },
    proc_pid_rusage: { args: [T.i32, T.i32, T.ptr], returns: T.i32 },
    proc_name: { args: [T.i32, T.ptr, T.u32], returns: T.i32 },
    proc_pidpath: { args: [T.i32, T.ptr, T.u32], returns: T.i32 },
    proc_pidinfo: { args: [T.i32, T.i32, T.u64, T.ptr, T.i32], returns: T.i32 },
    proc_pidfdinfo: { args: [T.i32, T.i32, T.i32, T.ptr, T.i32], returns: T.i32 },
    sysctlbyname: { args: [T.ptr, T.ptr, T.ptr, T.ptr, T.u64], returns: T.i32 },
    sysctl: { args: [T.ptr, T.u32, T.ptr, T.ptr, T.ptr, T.u64], returns: T.i32 },
    mach_host_self: { args: [], returns: T.u32 },
    mach_timebase_info: { args: [T.ptr], returns: T.i32 },
    host_statistics64: { args: [T.u32, T.i32, T.ptr, T.ptr], returns: T.i32 },
    notify_register_check: { args: [T.ptr, T.ptr], returns: T.u32 },
    notify_get_state: { args: [T.i32, T.ptr], returns: T.u32 },
  }).symbols;
let opened: ReturnType<typeof openLibSystem> | null = null;
export const libSystem = () => (opened ??= openLibSystem());

/** Text as C has it. */
export const text = (value: string) => Buffer.from(`${value}\0`);

function load() {
  const c = libSystem();
  const operation = text("file-read-data");
  const usage = new BigUint64Array(64);
  const name = Buffer.alloc(64);
  let pids = new Int32Array(4096);
  return {
    allows(pid: number, path: Buffer): boolean {
      // Intel passes variadic arguments like any other, so the path goes in both places.
      const address = ptr(path);
      return c.sandbox_check(pid, ptr(operation), FILTER_PATH | NO_REPORT, BigInt(address), 0n, 0n, 0n, 0n, address) === 0;
    },
    /** This user's processes. */
    list(): number[] {
      for (;;) {
        const count = c.proc_listpids(PROC_UID_ONLY, process.getuid!(), ptr(pids), pids.byteLength) / 4;
        if (count <= 0) throw new Error("macOS didn't list the running processes.");
        if (count < pids.length) return [...pids.subarray(0, count)].filter((pid) => pid > 1 && pid !== process.pid);
        pids = new Int32Array(pids.length * 2);
      }
    },
    measure(pid: number): Measured | null {
      if (c.proc_pid_rusage(pid, RUSAGE_INFO_V4, ptr(usage)) !== 0) return null;
      const length = c.proc_name(pid, ptr(name), name.length);
      return {
        pid,
        name: name.toString("utf8", 0, Math.max(0, length)).replace(/[^\x20-\x7e]/g, "?") || "unknown",
        bytes: Number(usage[FOOTPRINT]),
        written: Number(usage[LOGICAL_WRITES]),
      };
    },
    setting(key: string): number {
      const value = new Int32Array(1);
      if (c.sysctlbyname(ptr(text(key)), ptr(value), ptr(new BigUint64Array([4n])), null, 0n as never) !== 0) {
        throw new Error(`macOS doesn't know ${key}.`);
      }
      return value[0]!;
    },
  };
}

let loaded: ReturnType<typeof load> | null = null;
const system = () => (loaded ??= load());
const SHARED = Buffer.from("/private/tmp\0");

/** The processes of several turns at once. A turn is named by its folder, which must exist. */
export function processesByTurn(roots: string[]): Map<string, number[]> {
  const { allows, list } = system();
  const turns = roots.map((root) => ({ guard: Buffer.from(`${join(root, "guard")}\0`), above: Buffer.from(`${root}\0`), pids: [] as number[], root }));
  for (const pid of list()) {
    // A quick way past most processes: never true for an agent's.
    if (allows(pid, SHARED)) continue;
    // Some of macOS's own, such as iCloud's, may read everything in /private/tmp but not
    // /private/tmp itself, so the second half matters.
    turns.find(({ guard, above }) => allows(pid, guard) && !allows(pid, above))?.pids.push(pid);
  }
  return new Map(turns.map(({ root, pids }) => [root, pids]));
}

export const processesOf = (root: string): number[] => processesByTurn([root]).get(root)!;

export const measure = (pids: number[]): Measured[] => pids.flatMap((pid) => system().measure(pid) ?? []);

/** macOS's own judgement of how short memory is. */
export const memoryIsCritical = () => system().setting("kern.memorystatus_vm_pressure_level") >= 4;
/** How many processes one user may have. */
export const processesPerUser = () => system().setting("kern.maxprocperuid");

/** Kills until nothing is left. Returns the processes that would not go. */
export async function stopProcessesOf(root: string): Promise<number[]> {
  const killed = new Set<number>();
  const until = Date.now() + 5_000;
  let quiet = 0;
  for (;;) {
    const left = processesOf(root);
    quiet = left.length === 0 ? quiet + 1 : 0;
    if (quiet === 2 || Date.now() > until) return left;
    const fresh = left.some((pid) => !killed.has(pid));
    for (const pid of left) {
      killed.add(pid);
      try {
        process.kill(pid, "SIGKILL");
      } catch {
        // Already gone.
      }
    }
    // Something that keeps starting processes gets no time to start more.
    if (!fresh) await Bun.sleep(quiet ? 25 : 10);
  }
}
