// A pretend Mac for tests: a process table and readings that say what the test wants.
import type { Reading } from "./mac.ts";
import type { Proc, ProcessTable, Socket, Used } from "./table.ts";

export interface Fake extends Partial<Proc> {
  pid: number;
  path?: string;
  cwd?: string;
  args?: string[];
  used?: Partial<Used> | "denied";
  sockets?: Socket[];
}

export class FakeTable implements ProcessTable {
  processes = new Map<number, Fake>();

  constructor(...processes: Fake[]) {
    this.add({ pid: 1, parent: 0, uid: 0, command: "launchd", path: "/sbin/launchd", used: "denied" }, ...processes);
  }

  add(...processes: Fake[]) {
    for (const one of processes) this.processes.set(one.pid, one);
  }
  end(pid: number) {
    this.processes.delete(pid);
    for (const one of this.processes.values()) if (one.parent === pid) one.parent = 1;
  }

  one(pid: number): Proc | null {
    const one = this.processes.get(pid);
    return one ? { pid, parent: one.parent ?? 1, uid: one.uid ?? 501, startedAt: one.startedAt ?? pid * 1000, command: one.command ?? (one.path?.split("/").at(-1) ?? "").slice(0, 16) } : null;
  }
  list = () => [...this.processes.keys()].map((pid) => this.one(pid)!);
  path = (pid: number) => this.processes.get(pid)?.path ?? null;
  cwd = (pid: number) => this.processes.get(pid)?.cwd ?? null;
  args = (pid: number) => this.processes.get(pid)?.args ?? [];
  sockets = (pid: number) => this.processes.get(pid)?.sockets ?? [];
  used(pid: number) {
    const used = this.processes.get(pid)?.used;
    return used === "denied" ? used : { cpu: 0, memory: 0, disk: 0, energy: 0, ...used };
  }
}

export const GB = 1024 ** 3;
export const reading = (more: Partial<Reading> = {}): Reading => ({
  cpu: { busy: 0, idle: 0 },
  load: [1, 1, 1],
  memory: { total: 16 * GB, used: 8 * GB, wired: GB, compressed: GB, cached: 2 * GB, pressure: "normal" },
  swap: 0,
  disk: { total: 500e9, free: 100e9 },
  network: new Map(),
  gpu: 0.1,
  thermal: "nominal",
  self: 100e6,
  ...more,
});
