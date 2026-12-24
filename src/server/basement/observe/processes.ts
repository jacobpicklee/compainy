// Every process with what it uses, from one look at the process table to the next.
import type { Process } from "../../../shared/basement.ts";
import { Clock, type Now } from "./clock.ts";
import type { Proc, ProcessTable, Used } from "./table.ts";

/** A process as it's remembered between two looks. */
export interface Known extends Proc {
  path: string | null;
  name: string;
  /** The outermost .app folder it runs from. */
  app: string | null;
  kind: Process["kind"];
  /** False for other users' processes: macOS doesn't say what they use. */
  measured: boolean;
  /** Cores, bytes, bytes a second, milliwatts. */
  cpu: number;
  memory: number;
  disk: number;
  energy: number;
}
interface Entry extends Known {
  used: Used | null;
}

/** The folder of the app that a path is in, or is: the outermost, when apps are in each other. */
export function appOf(path: string): string | null {
  const app = /^.*?\.app(?=\/|$)/.exec(path)?.[0];
  // Python is an app inside a framework, but nobody opens or quits it as one.
  return app && !app.includes(".framework/") ? app : null;
}

/** Programs that belong to macOS. */
export const isApple = (path: string) => /^\/(System|usr\/(bin|sbin|libexec|lib)|bin|sbin|Library\/Apple|private\/var\/db)\//.test(path);

function kindOf(path: string | null, app: string | null, pid: number): Process["kind"] {
  if (!path) return pid <= 1 ? "system" : "process";
  // Apple's own apps, such as Notes, can be opened and quit like any other. Finder and friends aren't there.
  if (app && !/^\/(System\/Library|usr|Library\/Apple)\//.test(path)) return "app";
  return isApple(path) ? "system" : "process";
}

/** The file's name, which isn't cut at 16 characters. Not for programs whose file is named after their version. */
function nameOf(command: string, path: string | null): string {
  const file = path?.slice(path.lastIndexOf("/") + 1) ?? "";
  return file && (!command || file.startsWith(command)) ? file : command;
}

const keyOf = ({ pid, startedAt }: { pid: number; startedAt: number }) => `${pid}:${startedAt}`;

export class Sweep {
  private clock = new Clock();
  private entries = new Map<string, Entry>();
  private byPid = new Map<number, Entry>();

  constructor(private table: ProcessTable) {}

  /** Looks at the process table again. `every` is how often that happens now, in milliseconds. */
  look(now: Now, every: number) {
    const seconds = this.clock.tick(now, every);
    const entries = new Map<string, Entry>();
    this.byPid.clear();
    for (const proc of this.table.list()) {
      const key = keyOf(proc);
      const entry = this.entries.get(key) ?? this.meet(proc);
      // After its own parent ended, a process belongs to launchd. After exec, it's another program.
      if (entry.command !== proc.command) Object.assign(entry, this.meet(proc), { used: entry.used, measured: entry.measured });
      entry.parent = proc.parent;
      if (entry.measured) this.measure(entry, seconds);
      entries.set(key, entry);
      this.byPid.set(proc.pid, entry);
    }
    this.entries = entries;
  }

  /** Everything that ran at the last look. */
  all(): Iterable<Known> {
    return this.entries.values();
  }
  get(pid: number): Known | null {
    return this.byPid.get(pid) ?? null;
  }

  /** Names from the parent up to launchd. */
  parents(pid: number): string[] {
    const names: string[] = [];
    for (let at = this.byPid.get(this.byPid.get(pid)?.parent ?? 0); at && at.pid > 0 && names.length < 32; at = this.byPid.get(at.parent)) names.push(at.name);
    return names;
  }

  /** What all measured processes use together. */
  total(): { cpu: number; memory: number } {
    const total = { cpu: 0, memory: 0 };
    for (const { measured, cpu, memory } of this.entries.values()) if (measured) (total.cpu += cpu), (total.memory += memory);
    return total;
  }

  private meet(proc: Proc): Entry {
    const path = this.table.path(proc.pid);
    const app = path && appOf(path);
    const name = proc.pid === process.pid ? "compAIny" : nameOf(proc.command, path);
    return { ...proc, path, name, app, kind: kindOf(path, app, proc.pid), measured: true, cpu: 0, memory: 0, disk: 0, energy: 0, used: null };
  }

  private measure(entry: Entry, seconds: number | null) {
    const used = this.table.used(entry.pid);
    if (used === "denied") {
      // It won't be asked again.
      Object.assign(entry, { measured: false, cpu: 0, memory: 0, disk: 0, energy: 0, used: null });
      return;
    }
    if (!used) return;
    const last = entry.used;
    entry.used = used;
    entry.memory = used.memory;
    const rate = (what: "cpu" | "disk" | "energy") => (last && seconds !== null && used[what] >= last[what] ? (used[what] - last[what]) / seconds : 0);
    entry.cpu = rate("cpu") / 1e9;
    entry.disk = rate("disk");
    entry.energy = rate("energy") / 1e6;
  }
}
