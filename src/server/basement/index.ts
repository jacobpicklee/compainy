// The basement: looks after the Mac that compAIny runs on. This is its service, which starts and
// stops with the server. Here it measures, looks at what's on the Mac, and works out what may
// not be touched. Acting on it is `acting` (act/index.ts), and thinking about it the tech's job
// (tech/index.ts). Discord (../discord/basement.ts) is another way in for the owner. These are the
// ways in:
//
//   tech.say(text, "discord"), tech.newConversation("discord"), tech.stop()
//   acting.propose(requests, { why, turn, ownerStarted })   the tech wants something done
//   acting.answer(orderId, { answer, items, always, rev }, { via: "discord" })
//   acting.listen((event) => …)       work orders, notices and everything else, once it's stored
//   acting.log({ tool, tier, … })     a row in the logbook
//   acting.notebook.read / add / change / remove
//   acting.rules.propose(draft)       a rule, which waits for the owner
//   acting.records.mode() / paused() / settings(), and acting.setMode(change, "discord")
//   snapshot(), read(series, range), process(pid)            what is known about the Mac
//   onDiscord(state)                  how the bot stands, for the room
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { cpus, homedir } from "node:os";
import { join } from "node:path";
import { BASEMENT, type BasementLive, type BasementSnapshot, type Guarded, type GuardRequest, type MetricsHistory, type Process, type ProcessDetail, type Range, type SeriesId } from "../../shared/basement.ts";
import type { Plan } from "../engine/apart.ts";
import { Refusal } from "../errors.ts";
import type { Store } from "../store.ts";
import { Acting } from "./act/index.ts";
import { Tech } from "./tech/index.ts";
import { Beat } from "./observe/beat.ts";
import { isBuild } from "./observe/builds.ts";
import { type Now, now } from "./observe/clock.ts";
import { Guard, type Mark, type Target } from "./observe/guard.ts";
import { headline } from "./observe/headline.ts";
import { History, SERIES } from "./observe/history.ts";
import { Inventory, type Part, type Source } from "./observe/inventory.ts";
import { openMac, type Reading } from "./observe/mac.ts";
import { type Measured, Meter } from "./observe/metrics.ts";
import { parsePlist, string } from "./observe/plist.ts";
import { type Known, Sweep } from "./observe/processes.ts";
import { drawersOf, portRow, processRow, startupRows, systemRow } from "./observe/rows.ts";
import { type App, apps } from "./observe/sources/apps.ts";
import { brew } from "./observe/sources/brew.ts";
import { type Disk, volumes } from "./observe/sources/disks.ts";
import { devices, displays, hardware } from "./observe/sources/hardware.ts";
import { type Listener, ports } from "./observe/sources/ports.ts";
import { type Startup, startup } from "./observe/sources/startup.ts";
import { extensions, locksOf, macos, network, security, type Setting } from "./observe/sources/system.ts";
import { openTable, type ProcessTable } from "./observe/table.ts";
import type { Hands } from "./ops/index.ts";
import { BasementStore, MINUTE } from "./store.ts";

export type { Mark, Target } from "./observe/guard.ts";

const SECOND = 1000;
/** How often the Mac and its processes are measured, while somebody watches and otherwise. */
const EVERY = { metrics: [2 * SECOND, 15 * SECOND], processes: [5 * SECOND, 30 * SECOND] } as const;
const GUARD_EVERY = 5 * MINUTE;
/** The protected set follows the processes, which come and go. The website is told this often at most. */
const TELL_EVERY = 30 * SECOND;
const HOUR = 60 * MINUTE;
/** Processes in a list: by memory, and the busiest that this leaves out. */
const [BY_MEMORY, BY_CPU] = [80, 20];
/** How long a request waits for the protected set after a start. */
const READY = 5 * SECOND;
/** Protected for what they work on, not because something else needs them. */
const BUILDERS = new Set<string>(["running_from_project", "t3_tree", "descendant"]);
const cores = cpus().length;

export interface BasementOptions {
  store: Store;
  /** compAIny's data folder. */
  home: string;
  // Tests put their own in place of the Mac.
  /** The owner's home folder. */
  userHome?: string;
  read?: () => Reading;
  table?: ProcessTable;
  sources?: Source[];
  served?: () => Promise<number[]>;
  clock?: () => Now;
  /** Before the first look at what's on the Mac, so that starting stays quick. */
  delay?: number;
  /** What can act. It has to ask the basement what is protected, so it's made with that. */
  hands: (ask: Asks) => Hands;
  /** Runs the tech's turns. Without it nobody answers. */
  plan?: Plan;
  tech?: { turnMs?: number; probe?: () => Promise<string> };
}
/** What the hands ask while they work. */
export interface Asks {
  /** Why a path is protected, or null. */
  guarded: (path: string) => string | null;
  /** Something protected is building. */
  building: () => boolean;
  /** The Mac is short of memory or hot. */
  busy: () => boolean;
}

type Listening = (live: BasementLive) => void;

export class Basement {
  readonly store: BasementStore;
  readonly guard: Guard;
  readonly inventory: Inventory;
  /** Doing something about it all: work orders, the logbook, rules, the notebook. */
  readonly acting: Acting;
  /** Who the owner talks to about it all. */
  readonly tech: Tech;
  private meter: Meter;
  private sweep: Sweep;
  private history: History;
  private latest: Measured;
  private table: ProcessTable;
  private clock: () => Now;
  private sweptAt = -Infinity;
  private listeners = new Set<Listening>();
  private beats: Beat[];
  private changedParts = new Set<Part>();
  private telling: Timer | null = null;
  private guarded = "";
  private toldGuardAt = -Infinity;
  private bundles = new Map<string, string | null>();
  private stopped = false;
  private discord: BasementSnapshot["discord"] = null;
  private refreshing: Promise<void> = Promise.resolve();

  constructor(private options: BasementOptions) {
    const { store, home, userHome = homedir(), read = openMac(), table = openTable(), clock = now, delay, served = async () => [] } = options;
    this.table = table;
    this.clock = clock;
    this.store = new BasementStore(store);
    this.meter = new Meter(read);
    this.sweep = new Sweep(table);
    this.history = new History(this.store, clock().wall);
    this.latest = this.meter.measure(clock(), EVERY.metrics[0]);
    const sources = options.sources ?? [hardware, displays, devices, security, extensions, network, volumes, ports(table), macos, apps(userHome), startup({ home: userHome }), brew].map((source) => source as unknown as Source);
    this.inventory = new Inventory({ store: this.store, sources, busy: () => this.busy(), changed: (part) => this.changed(part), ...(delay !== undefined && { delay }) });
    this.guard = new Guard({
      table,
      served,
      place: () => ({ home: userHome, data: home, companies: store.companies(), listeners: this.listening(), jobs: this.items<Startup>("startup").map(({ key: label, pid }) => ({ label, pid })) }),
      kept: { all: () => this.store.kept(), add: (kept) => this.store.keep(kept), remove: (id) => this.store.letGo(id) },
      bundleId: (app) => this.bundleId(app),
    });
    const hands = options.hands({ guarded: (path) => this.guard.protects({ kind: "path", path })?.reason ?? null, building: () => this.building(), busy: () => this.busy() });
    this.acting = new Acting({
      store, hands, data: home, home: realpathSync(userHome),
      now: () => clock().wall,
      around: {
        ready: () => this.whenReady(),
        fresh: () => this.clock().steady - this.sweptAt >= SECOND && this.sweepNow(),
        protects: (target) => this.protects(target),
        nameOf: (id) => this.guard.entries().find((entry) => entry.id === id)?.name ?? null,
        folders: () => this.guard.folders(),
      },
      machine: () => this.machine(),
      startupChanged: () => void this.inventory.rescan(["startup"]).then(() => this.changed("startup"), (error) => console.error("The basement couldn't look at the startup items:", error)),
      changed: (part) => this.changed(part),
    });
    this.tech = new Tech({ store, basement: this, data: home, home: realpathSync(userHome), plan: options.plan, ...options.tech });
    this.beats = [
      new Beat(() => this.pace("metrics"), () => this.measure()),
      new Beat(() => this.pace("processes"), () => this.lookAtProcesses()),
      new Beat(() => GUARD_EVERY, () => this.refreshGuard()),
      new Beat(() => HOUR, () => this.store.prune(this.clock().wall)),
    ];
  }

  start() {
    this.sweepNow();
    // Rates need two looks, so the second comes soon.
    const first = [SECOND, SECOND, 0, MINUTE];
    this.beats.forEach((beat, i) => beat.start(first[i]));
    this.inventory.start();
    const { delay } = this.options;
    this.acting.start(delay === undefined ? {} : { delay });
    this.tech.start();
  }

  async stop() {
    this.stopped = true;
    this.tech.close();
    for (const beat of this.beats) beat.stop();
    if (this.telling) clearTimeout(this.telling);
    await Promise.all([this.inventory.stop(), this.refreshing, this.acting.stop()]);
    this.history.flush(this.clock().wall, true);
  }

  // ---- For the room

  snapshot(): BasementSnapshot {
    const { metrics } = this.latest;
    const at = this.clock().wall;
    return {
      ...this.acting.shown(),
      tech: this.tech.shown(),
      chat: this.tech.said(),
      ...headline(metrics),
      metrics,
      series: SERIES.map((series) => this.history.read(series, "1h", at)),
      processes: this.processes(),
      // Measured all the time, so it's newer than what diskutil said.
      volumes: this.items<Disk>("volumes").map(({ key: _, startup, ...volume }) => (startup ? { ...volume, ...metrics.disk } : volume)),
      drawers: drawersOf(this.inventory, this.store),
      startup: this.acting.withTurnedOff(startupRows(this.items<Startup>("startup"), this.guard)),
      locks: locksOf(this.items<Setting>("security"), (id, locked) => this.store.firstSeen(`lock:${id}`, locked)),
      ports: this.items<Listener>("ports").sort((a, b) => a.port - b.port).map((listener) => portRow(listener, this.sweep, this.guard)),
      guarded: this.guard.entries(),
      suggested: this.guard.suggested(),
      discord: this.discord,
      seq: this.options.store.lastSeq(),
    };
  }

  /** Whether the owner can answer on Discord: the bot is set up. Cards wait while its line is broken. */
  hasDiscord(): boolean {
    return this.discord !== null;
  }

  /** The bot was set up, or its line opened or broke. */
  onDiscord(state: NonNullable<BasementSnapshot["discord"]>) {
    if (this.stopped || (this.discord?.connected === state.connected && this.discord.channel === state.channel)) return;
    this.discord = state;
    this.changed("discord");
  }

  read(series: SeriesId, range: Range): MetricsHistory {
    return this.history.read(series, range, this.clock().wall);
  }

  process(pid: number): ProcessDetail {
    const known = this.sweep.get(pid);
    // Its number may be another process's by now.
    if (!known || this.table.one(pid)?.startedAt !== known.startedAt) throw new Refusal("That process isn't running any more.", 404);
    const own = this.table.sockets(pid).flatMap((socket) => (socket.kind === "listening" ? [{ port: socket.port, address: socket.address, pid, program: known.name }] : []));
    // Of other users' processes, only netstat says it.
    const open = own.length ? own : this.items<Listener>("ports").filter((listener) => listener.pid === pid);
    const rows = open.map((listener) => portRow(listener, this.sweep, this.guard));
    return {
      ...this.row(known),
      cwd: this.table.cwd(pid),
      signedBy: this.items<App>("apps").find(({ path }) => path === known.app)?.team || null,
      ports: [...new Map(rows.map((row) => [`${row.port} ${row.address}`, row])).values()],
    };
  }

  /** Measures what's behind these parts again. */
  async rescan(parts: Part[]) {
    await Promise.all([this.inventory.rescan(parts), this.acting.rescan(parts)]);
    if (parts.includes("guarded") || parts.includes("suggested")) await this.refreshGuard();
  }

  /** Calls back with every measurement, starting with the last one. As long as anybody does, it's measured more often. */
  watch(listener: Listening): () => void {
    const first = !this.listeners.size;
    this.listeners.add(listener);
    if (first) {
      this.beats[0]!.hurry(SECOND);
      this.beats[1]!.hurry(SECOND);
    }
    listener({ ...this.live(), processes: this.processes() });
    return () => void this.listeners.delete(listener);
  }

  // ---- The protected set

  /**
   * Why this may not be touched, or null. The policy asks it right before acting. About a process,
   * it looks at the process table again first.
   */
  protects(target: Target): Mark | null {
    if (target.kind === "process" && this.clock().steady - this.sweptAt >= SECOND) this.sweepNow();
    return this.guard.protects(target);
  }

  protect(request: GuardRequest): Guarded {
    const entry = this.guard.add(request);
    this.sweepNow();
    this.tellGuard(true);
    return entry;
  }

  unprotect(id: string) {
    this.guard.remove(id);
    this.sweepNow();
    this.tellGuard(true);
  }

  // ---- Measuring

  private pace(what: keyof typeof EVERY) {
    return EVERY[what][this.listeners.size ? 0 : 1];
  }

  private measure() {
    const at = this.clock();
    this.latest = this.meter.measure(at, this.pace("metrics"));
    this.history.add(this.latest);
    this.history.flush(at.wall);
    this.send(this.live());
  }

  private live(): BasementLive {
    return { metrics: this.latest.metrics, ...headline(this.latest.metrics) };
  }

  private lookAtProcesses() {
    this.sweepNow();
    this.tellGuard();
    if (this.listeners.size) this.send({ ...this.live(), processes: this.processes() });
  }

  private sweepNow() {
    const at = this.clock();
    this.sweptAt = at.steady;
    this.sweep.look(at, this.pace("processes"));
    this.guard.look(this.sweep.all(), at.steady);
  }

  private send(live: BasementLive) {
    for (const listener of this.listeners) listener(live);
  }

  private busy() {
    const { memory, thermal } = this.latest.metrics;
    return memory.pressure !== "normal" || thermal === "serious" || thermal === "critical";
  }

  /** Until the protected set was worked out once: before that, everything counts as protected. */
  private async whenReady(): Promise<boolean> {
    for (const end = Date.now() + READY; !this.guard.ready && !this.stopped && Date.now() < end; ) await Bun.sleep(50);
    return this.guard.ready;
  }

  private building(): boolean {
    return [...this.sweep.all()].some((one) => {
      const mark = this.guard.known(one.pid);
      return mark !== null && BUILDERS.has(mark.code) && isBuild(this.table, one);
    });
  }

  private machine() {
    const { disk, swap, memory } = this.latest.metrics;
    return { diskFree: disk.free, diskFreeShare: disk.free / disk.total, swap: swap.used, pressure: memory.pressure, protectedBuild: this.building() };
  }

  // ---- Processes

  private processes(): Process[] {
    const all = [...this.sweep.all()].filter(({ measured }) => measured).sort((a, b) => b.memory - a.memory);
    const busiest = all.slice(BY_MEMORY).sort((a, b) => b.cpu - a.cpu).slice(0, BY_CPU).filter(({ cpu }) => cpu > 0);
    const { cpu, memory } = this.latest.metrics;
    return [...[...all.slice(0, BY_MEMORY), ...busiest].map((one) => this.row(one)), systemRow({ cpu: cpu * cores, memory: memory.used }, this.sweep.total())];
  }

  private row(one: Known): Process {
    return this.acting.withApp(processRow(one, this.sweep, this.guard, one.app && this.bundleId(one.app)));
  }

  private bundleId(app: string): string | null {
    if (!this.bundles.has(app)) this.bundles.set(app, readBundleId(app));
    return this.bundles.get(app)!;
  }

  // ---- What's on the Mac

  private items<T extends { key: string }>(source: string): T[] {
    return [...(this.inventory.found<T>(source)?.items ?? [])];
  }

  /** With the pids of now: a program that started again listens under another one. */
  private listening() {
    const running = new Map([...this.sweep.all()].map(({ path, pid }) => [path, pid]));
    return this.items<Listener>("ports").map(({ port, path, pid }) => ({ port, path, pid: this.sweep.get(pid ?? 0)?.path === path ? pid : (running.get(path) ?? null) }));
  }

  private refreshGuard(): Promise<void> {
    // One after the other: the owner may ask for it while it's being done.
    const next = this.refreshing.then(async () => {
      if (this.stopped) return;
      // An app may have been updated or replaced.
      this.bundles.clear();
      await this.guard.refresh();
      if (this.stopped) return;
      this.sweepNow();
      this.tellGuard();
    });
    this.refreshing = next.catch(() => {});
    return next;
  }

  private tellGuard(soon = false) {
    const at = this.clock().steady;
    if (!soon && at - this.toldGuardAt < TELL_EVERY) return;
    const guarded = JSON.stringify([this.guard.entries(), this.guard.suggested()]);
    if (guarded === this.guarded) return;
    this.guarded = guarded;
    this.toldGuardAt = at;
    this.changed("guarded");
    this.changed("suggested");
  }

  /** Several often change together, and one event is enough for them. */
  private changed(part: Part) {
    this.changedParts.add(part);
    this.telling ??= setTimeout(() => {
      this.telling = null;
      const parts = [...this.changedParts];
      this.changedParts.clear();
      if (!this.stopped) this.options.store.emit(BASEMENT, { type: "basement.changed", parts });
    }, SECOND);
  }
}

function readBundleId(app: string): string | null {
  const path = join(app, "Contents", "Info.plist");
  try {
    return (existsSync(path) && string(parsePlist(readFileSync(path))?.CFBundleIdentifier)) || null;
  } catch {
    return null;
  }
}
