// The few system calls Bun has no function for. In-process, so nothing is started to look at a
// process or a path.
import { dlopen, FFIType as T, ptr } from "bun:ffi";
import { closeSync, writeSync } from "node:fs";

const PATH_MAX = 1024;
const RENAME_EXCL = 4;
const ALL_PIDS = 1;
const TBSD_INFO = 3;
const ZOMBIE = 5;
const NOFOLLOW = 1;
/** struct kinfo_proc, which unlike libproc can also be read for another user's process. */
const KINFO = { size: 648, stat: 36, name: 243, uid: 420 } as const;
/** struct proc_bsdinfo. */
const BSD = { size: 136, status: 4, uid: 20, seconds: 120, micros: 128 } as const;

export interface ProcessInfo {
  pid: number;
  /** Microseconds since 1970. With the pid, says which process this is. */
  startedUs: number;
  uid: number;
  zombie: boolean;
  name: string;
  /** Empty when macOS doesn't tell. */
  path: string;
}

function load() {
  const { symbols: c } = dlopen("/usr/lib/libSystem.B.dylib", {
    realpath: { args: [T.ptr, T.ptr], returns: T.u64 },
    getattrlist: { args: [T.ptr, T.ptr, T.ptr, T.u64, T.u32], returns: T.i32 },
    renamex_np: { args: [T.ptr, T.ptr, T.u32], returns: T.i32 },
    proc_listpids: { args: [T.u32, T.u32, T.ptr, T.i32], returns: T.i32 },
    proc_pidinfo: { args: [T.i32, T.i32, T.u64, T.ptr, T.i32], returns: T.i32 },
    proc_pidpath: { args: [T.i32, T.ptr, T.u32], returns: T.i32 },
    sysctl: { args: [T.ptr, T.u32, T.ptr, T.ptr, T.ptr, T.u64], returns: T.i32 },
    pipe: { args: [T.ptr], returns: T.i32 },
  });
  return c;
}

let loaded: ReturnType<typeof load> | null = null;
const system = () => (loaded ??= load());

const cstring = (value: string): Buffer => {
  if (value.includes("\0")) throw new Error("A path can't have a zero in it.");
  return Buffer.from(`${value}\0`);
};
const textIn = (bytes: Buffer, from = 0, max = bytes.length - from): string => {
  const end = bytes.indexOf(0, from);
  return bytes.toString("utf8", from, end < 0 || end > from + max ? from + max : end);
};

/**
 * Every link resolved, and every part as it is written on the disk: the disk ignores case. The C
 * function never opens the folder, which could wait for a privacy question nobody sees.
 */
export function realPath(path: string): string | null {
  const out = Buffer.alloc(PATH_MAX + 1);
  return system().realpath(ptr(cstring(path)), ptr(out)) ? textIn(out) : null;
}

/** The last part of a path as it is written on the disk. A link gives its own name. */
export function leafName(path: string): string | null {
  // struct attrlist, asking only for the name.
  const want = Buffer.alloc(24);
  want.writeUInt16LE(5, 0);
  want.writeUInt32LE(1, 4);
  const out = Buffer.alloc(PATH_MAX + 64);
  if (system().getattrlist(ptr(cstring(path)), ptr(want), ptr(out), BigInt(out.length), NOFOLLOW) !== 0) return null;
  return textIn(out, 4 + out.readInt32LE(4));
}

/** Moves something, but never over something else. */
export const renameExclusive = (from: string, to: string): boolean =>
  system().renamex_np(ptr(cstring(from)), ptr(cstring(to)), RENAME_EXCL) === 0;

export function pathOf(pid: number): string {
  const out = Buffer.alloc(4 * PATH_MAX);
  const length = system().proc_pidpath(pid, ptr(out), out.length);
  return length > 0 ? out.toString("utf8", 0, length) : "";
}

export function processInfo(pid: number): ProcessInfo | null {
  if (!Number.isInteger(pid) || pid < 1) return null;
  const kinfo = Buffer.alloc(KINFO.size);
  const size = new BigUint64Array([BigInt(kinfo.length)]);
  // CTL_KERN, KERN_PROC, KERN_PROC_PID
  const ok = system().sysctl(ptr(new Int32Array([1, 14, 1, pid])), 4, ptr(kinfo), ptr(size), null, 0n as never) === 0;
  if (!ok || size[0] !== BigInt(KINFO.size)) return null;
  const info: ProcessInfo = {
    pid,
    startedUs: Number(kinfo.readBigInt64LE(0)) * 1e6 + kinfo.readInt32LE(8),
    uid: kinfo.readUInt32LE(KINFO.uid),
    zombie: kinfo.readUInt8(KINFO.stat) === ZOMBIE,
    name: textIn(kinfo, KINFO.name, 16),
    path: pathOf(pid),
  };
  // Both say the same; libproc is the documented one, so it wins where it answers.
  const bsd = Buffer.alloc(BSD.size);
  if (system().proc_pidinfo(pid, TBSD_INFO, 0n as never, ptr(bsd), bsd.length) === bsd.length) {
    info.startedUs = Number(bsd.readBigUInt64LE(BSD.seconds)) * 1e6 + Number(bsd.readBigUInt64LE(BSD.micros));
    info.uid = bsd.readUInt32LE(BSD.uid);
    info.zombie = bsd.readUInt32LE(BSD.status) === ZOMBIE;
  }
  return info;
}

/** The programs that run now, by path. */
export function runningPaths(): string[] {
  let pids = new Int32Array(4096);
  for (;;) {
    const count = system().proc_listpids(ALL_PIDS, 0, ptr(pids), pids.byteLength) / 4;
    if (count < pids.length) {
      return [...new Set([...pids.subarray(0, Math.max(0, count))].filter((pid) => pid > 0).map(pathOf).filter(Boolean))];
    }
    pids = new Int32Array(pids.length * 2);
  }
}

/**
 * Starts something with these bytes on its standard input. They go straight into the pipe, before
 * the program starts, so no copy of them is left behind in this process. All in one go without
 * waiting, so nothing else can be started that would inherit the pipe. For at most a few kilobytes.
 */
export function withInput<R>(bytes: Uint8Array, start: (input: number) => R): R {
  const ends = new Int32Array(2);
  if (system().pipe(ptr(ends)) !== 0) throw new Error("macOS gave no pipe.");
  const [read, write] = [ends[0]!, ends[1]!];
  let open = true;
  try {
    writeSync(write, bytes);
    closeSync(write);
    open = false;
    return start(read);
  } finally {
    if (open) closeSync(write);
    closeSync(read);
  }
}
