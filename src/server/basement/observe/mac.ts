// Reads the whole Mac's numbers from macOS itself: Mach, sysctl, IOKit and the notification
// center. No program is started, so it's cheap enough for every two seconds.
import { dlopen, FFIType as T, type Pointer, ptr } from "bun:ffi";
import { statfsSync } from "node:fs";
import type { Pressure, Thermal } from "../../../shared/basement.ts";
import { libSystem, text } from "../../runner/processes.ts";

const HOST_CPU_LOAD_INFO = 3;
const HOST_VM_INFO64 = 4;
const RUSAGE_INFO_V4 = 4;
const FOOTPRINT = 9;
// Everything the routing table knows of every interface, with counters that 4 GB don't overflow.
const INTERFACES = [4 /* CTL_NET */, 17 /* PF_ROUTE */, 0, 0, 6 /* NET_RT_IFLIST2 */, 0];
const RTM_IFINFO2 = 0x12;
const AF_LINK = 18;
const IFF_UP = 1;
const UTF8 = 0x08000100;
const SINT64 = 4;

/** One reading. Counters only ever grow, so rates come from two of them. */
export interface Reading {
  /** Ticks since the Mac started, all cores together. They wrap at 2^32. */
  cpu: { busy: number; idle: number };
  load: [number, number, number];
  memory: { total: number; used: number; wired: number; compressed: number; cached: number; pressure: Pressure };
  swap: number;
  disk: { total: number; free: number };
  /** Bytes since each interface came up. */
  network: Map<string, { down: number; up: number }>;
  gpu: number | null;
  thermal: Thermal;
  self: number;
}

const pressureOf = (level: number): Pressure => (level >= 4 ? "critical" : level >= 2 ? "warn" : "normal");
const THERMAL: Thermal[] = ["nominal", "fair", "serious", "critical"];
/** Those that lead somewhere: the cables, Wi-Fi, tunnels and bridges, not what macOS talks to itself through. */
const counts = (name: string) => /^(en|utun|bridge)/.test(name);

function openGraphics() {
  const io = dlopen("/System/Library/Frameworks/IOKit.framework/IOKit", {
    IOServiceMatching: { args: [T.ptr], returns: T.ptr },
    IOServiceGetMatchingServices: { args: [T.u32, T.ptr, T.ptr], returns: T.i32 },
    IOIteratorNext: { args: [T.u32], returns: T.u32 },
    IORegistryEntryCreateCFProperty: { args: [T.u32, T.ptr, T.ptr, T.u32], returns: T.ptr },
    IOObjectRelease: { args: [T.u32], returns: T.i32 },
  }).symbols;
  const cf = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFStringCreateWithCString: { args: [T.ptr, T.ptr, T.u32], returns: T.ptr },
    CFDictionaryGetValue: { args: [T.ptr, T.ptr], returns: T.ptr },
    CFNumberGetValue: { args: [T.ptr, T.i64, T.ptr], returns: T.bool },
    CFRelease: { args: [T.ptr], returns: T.void },
  }).symbols;
  const name = (value: string) => cf.CFStringCreateWithCString(null, ptr(text(value)), UTF8) as Pointer;
  const statistics = name("PerformanceStatistics");
  const utilization = name("Device Utilization %");
  const accelerator = text("IOAccelerator");
  const found = new Uint32Array(1);
  const number = new BigInt64Array(1);
  /** The busiest graphics processor's share, or null when none says. */
  return (): number | null => {
    // The matching dictionary is used up by the call.
    if (io.IOServiceGetMatchingServices(0, io.IOServiceMatching(ptr(accelerator)), ptr(found)) !== 0) return null;
    const list = found[0]!;
    let most: number | null = null;
    for (let entry = io.IOIteratorNext(list); entry !== 0; entry = io.IOIteratorNext(list)) {
      const values = io.IORegistryEntryCreateCFProperty(entry, statistics, null, 0);
      if (values) {
        const value = cf.CFDictionaryGetValue(values, utilization);
        if (value && cf.CFNumberGetValue(value, BigInt(SINT64), ptr(number))) most = Math.max(most ?? 0, Number(number[0]) / 100);
        cf.CFRelease(values);
      }
      io.IOObjectRelease(entry);
    }
    io.IOObjectRelease(list);
    return most;
  };
}

/** Opens what is needed once, and gives the function that reads. */
export function openMac(): () => Reading {
  const c = libSystem();
  const host = c.mach_host_self();
  const length = new BigUint64Array(1);
  const count = new Uint32Array(1);
  const ticks = new Uint32Array(4);
  const vm = new DataView(new ArrayBuffer(512));
  const usage = new BigUint64Array(64);
  const value = new DataView(new ArrayBuffer(64));
  const interfaces = new Int32Array(INTERFACES);
  let routes = Buffer.alloc(32 * 1024);

  const names = new Map<string, Buffer>();
  const sysctl = (key: string): DataView => {
    let name = names.get(key);
    if (!name) names.set(key, (name = text(key)));
    length[0] = BigInt(value.byteLength);
    if (c.sysctlbyname(ptr(name), ptr(value), ptr(length), null, 0n) !== 0) throw new Error(`macOS doesn't know ${key}.`);
    return value;
  };
  const total = Number(sysctl("hw.memsize").getBigUint64(0, true));
  const page = Number(sysctl("hw.pagesize").getBigUint64(0, true));

  const token = new Int32Array(1);
  const state = new BigUint64Array(1);
  const heard = c.notify_register_check(ptr(text("com.apple.system.thermalpressurelevel")), ptr(token)) === 0;
  const thermal = (): Thermal => {
    if (!heard || c.notify_get_state(token[0]!, ptr(state)) !== 0) return "nominal";
    // macOS has a fifth level, in which it's about to put the Mac to sleep.
    return THERMAL[Math.min(Number(state[0]), 3)]!;
  };

  let graphics: (() => number | null) | null = null;
  try {
    graphics = openGraphics();
  } catch {
    // Then there's no number for it.
  }

  const network = (): Reading["network"] => {
    const seen: Reading["network"] = new Map();
    for (let tries = 0; ; tries++) {
      length[0] = BigInt(routes.length);
      if (c.sysctl(ptr(interfaces), INTERFACES.length, ptr(routes), ptr(length), null, 0n) === 0) break;
      if (tries === 4) return seen;
      routes = Buffer.alloc(routes.length * 2);
    }
    const end = Number(length[0]);
    for (let at = 0; at + 4 <= end; ) {
      const size = routes.readUInt16LE(at);
      if (size === 0) break;
      // An if_msghdr2 of 160 bytes, and after it the address that has the name.
      if (routes[at + 3] === RTM_IFINFO2 && routes[at + 161] === AF_LINK && routes.readInt32LE(at + 8) & IFF_UP) {
        const name = routes.toString("latin1", at + 168, at + 168 + routes[at + 165]!);
        if (counts(name)) seen.set(name, { down: Number(routes.readBigUInt64LE(at + 96)), up: Number(routes.readBigUInt64LE(at + 104)) });
      }
      at += size;
    }
    return seen;
  };

  const memory = (): Reading["memory"] => {
    count[0] = 38;
    if (c.host_statistics64(host, HOST_VM_INFO64, ptr(vm), ptr(count)) !== 0) throw new Error("macOS didn't say how its memory is used.");
    const pages = (at: number) => vm.getUint32(at, true) * page;
    // The same sums as Activity Monitor's.
    const [wired, purgeable, compressed, files, anonymous] = [pages(12), pages(88), pages(128), pages(136), pages(140)];
    return {
      total,
      used: Math.max(0, anonymous - purgeable) + wired + compressed,
      wired,
      compressed,
      cached: files + purgeable,
      pressure: pressureOf(sysctl("kern.memorystatus_vm_pressure_level").getInt32(0, true)),
    };
  };

  return () => {
    count[0] = 4;
    if (c.host_statistics64(host, HOST_CPU_LOAD_INFO, ptr(ticks), ptr(count)) !== 0) throw new Error("macOS didn't say how busy it is.");
    const [user, system, idle, nice] = ticks as unknown as [number, number, number, number];
    const averages = sysctl("vm.loadavg");
    const scale = Number(averages.getBigInt64(16, true)) || 1;
    const load: Reading["load"] = [0, 4, 8].map((at) => averages.getUint32(at, true) / scale) as Reading["load"];
    const swap = Number(sysctl("vm.swapusage").getBigUint64(16, true));
    // Every volume of the startup disk shares its free space, so any of them tells it.
    const disk = statfsSync("/System/Volumes/Data");
    const self = c.proc_pid_rusage(process.pid, RUSAGE_INFO_V4, ptr(usage)) === 0 ? Number(usage[FOOTPRINT]) : 0;
    return {
      cpu: { busy: (user + system + nice) % 2 ** 32, idle },
      load,
      memory: memory(),
      swap,
      disk: { total: disk.blocks * disk.bsize, free: disk.bavail * disk.bsize },
      network: network(),
      gpu: graphics?.() ?? null,
      thermal: thermal(),
      self,
    };
  };
}

/** Seconds since 1970 at which the Mac started. */
export function startedAt(): number {
  const value = new DataView(new ArrayBuffer(16));
  if (libSystem().sysctlbyname(ptr(text("kern.boottime")), ptr(value), ptr(new BigUint64Array([16n])), null, 0n) !== 0) return 0;
  return Number(value.getBigInt64(0, true));
}
