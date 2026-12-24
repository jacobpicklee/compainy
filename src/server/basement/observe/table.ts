// macOS's process table, read through libproc and sysctl: who runs, from where, what it uses
// and whom it's connected to. Other parts get it as `ProcessTable`, which tests can fake.
import { ptr } from "bun:ffi";
import { libSystem } from "../../runner/processes.ts";

const RUSAGE_INFO_V6 = 6;
// Where things are in macOS's rusage_info_v6, in 8-byte steps.
const USER = 2, SYSTEM = 3, FOOTPRINT = 9, READ = 18, WRITTEN = 19, ENERGY = 42;
// And in a kinfo_proc, in bytes.
const INFO = 648, PID = 40, COMMAND = 243, UID = 420, PARENT = 560;
const PIDLISTFDS = 1, PIDVNODEPATHINFO = 9, FD_SOCKET = 2, FD_SOCKETINFO = 3;
const SOCKET_TCP = 2, SOCKET_UNIX = 3, LISTENING = 1, CONNECTED = 4;

export interface Proc {
  pid: number;
  parent: number;
  uid: number;
  /** Milliseconds since 1970. With the pid, says which process this is. */
  startedAt: number;
  /** At most 16 characters. */
  command: string;
}

/** Counted since the process started, except the memory. */
export interface Used {
  /** Nanoseconds on a core. */
  cpu: number;
  memory: number;
  disk: number;
  /** Nanojoules. */
  energy: number;
}

export type Socket =
  | { kind: "listening"; port: number; address: string }
  /** `near`: the other end is on this Mac. */
  | { kind: "connected"; port: number; to: number; near: boolean }
  /** `path` is its own, `peer` that of the socket it's connected to. */
  | { kind: "unix"; path: string; peer: string };

export interface ProcessTable {
  list(): Proc[];
  one(pid: number): Proc | null;
  path(pid: number): string | null;
  /** Only of this user's processes. */
  cwd(pid: number): string | null;
  /** "denied" for other users' processes, null for one that's gone. */
  used(pid: number): Used | "denied" | null;
  sockets(pid: number): Socket[];
  /** What it was started with. It can hold secrets, so it's never kept or shown. */
  args(pid: number): string[];
}

export function openTable(): ProcessTable {
  const c = libSystem();
  const length = new BigUint64Array(1);
  const usage = new BigUint64Array(64);
  const path = Buffer.alloc(4096);
  const folders = Buffer.alloc(2352);
  const socket = Buffer.alloc(792);
  const single = Buffer.alloc(INFO);
  let all = Buffer.alloc(INFO * 1024);
  let files = Buffer.alloc(8 * 256);

  const base = new Uint32Array(2);
  c.mach_timebase_info(ptr(base));
  const nanoseconds = base[1] ? base[0]! / base[1] : 1;

  const cut = (from: Buffer, at: number, size: number) => {
    const end = from.indexOf(0, at);
    return from.toString("utf8", at, end < 0 || end > at + size ? at + size : end);
  };
  const read = (from: Buffer, at: number): Proc => ({
    pid: from.readInt32LE(at + PID),
    parent: from.readInt32LE(at + PARENT),
    uid: from.readUInt32LE(at + UID),
    startedAt: Number(from.readBigInt64LE(at)) * 1000 + Math.floor(from.readInt32LE(at + 8) / 1000),
    command: cut(from, at + COMMAND, 17),
  });
  const everything = new Int32Array([1 /* CTL_KERN */, 14 /* KERN_PROC */, 0 /* KERN_PROC_ALL */]);
  const byPid = new Int32Array([1, 14, 1 /* KERN_PROC_PID */, 0]);

  /** IPv4 as such, also when it is wrapped in IPv6. */
  const address = (at: number, v4: boolean) => {
    const bytes = socket.subarray(at, at + 16);
    const wrapped = !v4 && bytes.subarray(0, 10).every((byte) => byte === 0) && bytes[10] === 0xff && bytes[11] === 0xff;
    if (v4 || wrapped) return [...bytes.subarray(12)].join(".");
    if (bytes.every((byte) => byte === 0)) return "::";
    if (bytes.subarray(0, 15).every((byte) => byte === 0) && bytes[15] === 1) return "::1";
    return Array.from({ length: 8 }, (_, i) => bytes.readUInt16BE(i * 2).toString(16)).join(":");
  };

  return {
    list() {
      for (let tries = 0; ; tries++) {
        length[0] = BigInt(all.length);
        if (c.sysctl(ptr(everything), 3, ptr(all), ptr(length), null, 0n) === 0) break;
        if (tries === 6) throw new Error("macOS didn't list the running processes.");
        all = Buffer.alloc(all.length * 2);
      }
      return Array.from({ length: Math.floor(Number(length[0]) / INFO) }, (_, i) => read(all, i * INFO));
    },
    one(pid) {
      byPid[3] = pid;
      length[0] = BigInt(INFO);
      // For a pid that isn't used, it succeeds with nothing.
      if (c.sysctl(ptr(byPid), 4, ptr(single), ptr(length), null, 0n) !== 0 || Number(length[0]) !== INFO) return null;
      return read(single, 0);
    },
    path(pid) {
      const size = c.proc_pidpath(pid, ptr(path), path.length);
      return size > 0 ? path.toString("utf8", 0, size) : null;
    },
    cwd(pid) {
      if (c.proc_pidinfo(pid, PIDVNODEPATHINFO, 0n, ptr(folders), folders.length) !== folders.length) return null;
      return cut(folders, 152, 1024) || null;
    },
    used(pid) {
      // Fails for another user's process, and for one that's gone. Which of the two, `one` knows.
      if (c.proc_pid_rusage(pid, RUSAGE_INFO_V6, ptr(usage)) !== 0) return this.one(pid) ? "denied" : null;
      return {
        cpu: Number(usage[USER]! + usage[SYSTEM]!) * nanoseconds,
        memory: Number(usage[FOOTPRINT]),
        disk: Number(usage[READ]! + usage[WRITTEN]!),
        energy: Number(usage[ENERGY]),
      };
    },
    sockets(pid) {
      let size = 0;
      for (;;) {
        size = c.proc_pidinfo(pid, PIDLISTFDS, 0n, ptr(files), files.length);
        if (size <= 0) return [];
        if (size < files.length) break;
        files = Buffer.alloc(files.length * 2);
      }
      const found: Socket[] = [];
      for (let at = 0; at + 8 <= size; at += 8) {
        if (files.readUInt32LE(at + 4) !== FD_SOCKET) continue;
        if (c.proc_pidfdinfo(pid, files.readInt32LE(at), FD_SOCKETINFO, ptr(socket), socket.length) !== socket.length) continue;
        const kind = socket.readInt32LE(256);
        if (kind === SOCKET_TCP) {
          const state = socket.readInt32LE(344);
          // Ports are in network order.
          const [to, port] = [socket.readUInt16BE(264), socket.readUInt16BE(268)];
          const v4 = (socket[288]! & 1) !== 0;
          if (state === LISTENING) found.push({ kind: "listening", port, address: address(312, v4) });
          if (state === CONNECTED) {
            const [far, near] = [address(296, v4), address(312, v4)];
            found.push({ kind: "connected", port, to, near: far.startsWith("127.") || far === "::1" || far === near });
          }
        } else if (kind === SOCKET_UNIX) {
          const [path, peer] = [cut(socket, 282, 104), cut(socket, 537, 104)];
          if (path || peer) found.push({ kind: "unix", path, peer });
        }
      }
      return found;
    },
    args(pid) {
      const request = new Int32Array([1, 49 /* KERN_PROCARGS2 */, pid]);
      const bytes = Buffer.alloc(32 * 1024);
      length[0] = BigInt(bytes.length);
      if (c.sysctl(ptr(request), 3, ptr(bytes), ptr(length), null, 0n) !== 0 || Number(length[0]) < 8) return [];
      // How many, the program's path, some empty space, and then one after the other. The environment follows.
      const count = bytes.readInt32LE(0);
      let at = bytes.indexOf(0, 4);
      while (at < bytes.length && bytes[at] === 0) at++;
      const found: string[] = [];
      while (found.length < count && at < Number(length[0])) {
        const end = bytes.indexOf(0, at);
        if (end < 0) break;
        found.push(bytes.toString("utf8", at, end));
        at = end + 1;
      }
      return found;
    },
  };
}
