// The protected set: what the basement may not quit, stop, clean or turn off, and why. compAIny
// and T3 Code with their projects, what runs from there with everything it started, what started
// it and what it's connected to, macOS's essentials, and what the owner added.
import { basename, dirname, isAbsolute, resolve } from "node:path";
import { realpathSync } from "node:fs";
import type { Guarded, GuardRequest, Suggested } from "../../../shared/basement.ts";
import { Refusal } from "../../errors.ts";
import type { Kept } from "../store.ts";
import { expand, Files, findLinks, INTERPRETER, type Links, type Mark, type Place, plain, rank, treeOf, type Why, within } from "./links.ts";
import { appOf, isApple, type Known } from "./processes.ts";
import type { Proc, ProcessTable } from "./table.ts";

export type { Mark, Why } from "./links.ts";

/** What somebody wants to know about, or do something to. */
export type Target =
  /** Without the start, whatever has the pid now. */
  | { kind: "process"; pid: number; startedAt?: number }
  /** A file or folder. One that has something protected in it counts too. */
  | { kind: "path"; path: string }
  | { kind: "app"; bundleId: string; path?: string }
  | { kind: "startup"; label: string; plist?: string; program?: string };

const MAC: Guarded = { id: "macos", name: "Finder, Dock, WindowServer and friends", to: "mac", why: "macOS needs them", manual: false };
const macMark: Mark = { code: "always", reason: "Part of macOS", guardedId: MAC.id };
const selfMark: Mark = { code: "always", reason: "compAIny itself", guardedId: "compainy" };
/** Until everything was looked at once. Better too careful than too late. */
const earlyMark: Mark = { code: "always", reason: "The basement has only just started, and doesn't know yet what is protected", guardedId: "compainy" };

const ESSENTIAL = new Set(
  ("WindowServer loginwindow Finder Dock SystemUIServer launchd kernel_task coreservicesd launchservicesd ControlCenter NotificationCenter UserEventAgent cfprefsd distnoted mds mds_stores " +
    "fseventsd logd syslogd notifyd configd powerd diskarbitrationd opendirectoryd securityd trustd tccd coreauthd WindowManager universalaccessd Spotlight sharingd mDNSResponder bluetoothd " +
    "airportd usernoted coreduetd runningboardd lsd pboard AirPlayXPCHelper")
    .split(" ")
    // As long as the process table has them.
    .map((name) => name.slice(0, 16)),
);
const ESSENTIAL_APPS = new Set(
  "finder dock loginwindow systemuiserver controlcenter notificationcenterui windowserver coreservices.uiagent universalaccessd windowmanager spotlight notificationcenter coreservices.launchservicesd".split(" ").map((name) => `com.apple.${name}`),
);
const ESSENTIAL_PATHS = ["/System/Library/CoreServices", "/sbin/launchd"];

/** Another program of the owner's could call itself Finder. */
const essential = ({ command, path, uid }: Pick<Known, "command" | "path" | "uid">, owner: number) => ESSENTIAL.has(command) && (uid !== owner || Boolean(path && isApple(path)));

/** Whatever these start is protected as well. */
const STARTS: Why[] = ["t3_tree", "installed_build", "running_from_project", "descendant"];
const CWD_EVERY = 60_000;
const SOCKETS_EVERY = 60_000;
const SYSTEM_SOCKET = /^\/(private\/)?var\/(run|db)\/|^\/(System|usr|Library)\/|com\.apple\./;

/** Where a process runs. Read when it's new, and again once a minute: a shell goes from folder to folder. */
interface Whereabouts {
  startedAt: number;
  cwd: string | null;
  /** The script, for a program such as python. */
  script: string | null;
}
interface Dependency {
  pid: number;
  startedAt: number;
  mark: Mark;
  entry: Guarded;
}

export interface GuardOptions {
  table: ProcessTable;
  /** Asked again each time: floors come and go, and so do ports. */
  place: () => Place;
  kept: { all(): Kept[]; add(kept: Kept): void; remove(id: string): boolean };
  bundleId: (app: string) => string | null;
  /** The local ports that Tailscale passes on to. */
  served: () => Promise<number[]>;
  uid?: number;
  self?: number;
}

export class Guard {
  private files = new Files();
  private links: Links = { entries: [], trees: [], files: [], labels: [], suggested: [] };
  /** The installed programs and launch agents' files among them, by path. */
  private installed = new Map<string, Mark>();
  private ports: number[] = [];
  /** Whether everything was looked at once, so that a null from `protects` can be trusted. */
  ready = false;

  private where = new Map<number, Whereabouts>();
  private cwdsAt = -Infinity;
  private socketsAt = -Infinity;
  private dependencies: Dependency[] = [];

  /** What the owner added, as it's stored. */
  private kept: Kept[] = [];

  /** What the last look at the processes found. */
  private pids = new Map<number, { startedAt: number; mark: Mark }>();
  private running: { entries: Guarded[]; files: { path: string; mark: Mark; fileOnly: boolean }[]; apps: { path: string; mark: Mark }[] } = { entries: [], files: [], apps: [] };
  /** From everything together, so that asking is quick. */
  private paths = new Map<string, { mark: Mark; fileOnly: boolean }>();
  private bundles = new Map<string, Mark>();
  private labels = new Map<string, Mark>();
  private readonly uid: number;
  private readonly self: number;

  constructor(private options: GuardOptions) {
    this.uid = options.uid ?? process.getuid!();
    this.self = options.self ?? process.pid;
    this.kept = options.kept.all();
  }

  // ---- Working it out

  /** Looks at the files again: projects, installed programs, launch agents. Every few minutes. */
  async refresh() {
    const [links, ports] = [await findLinks(this.files, this.options.place()), await this.options.served()];
    this.links = links;
    this.installed = new Map(links.files.map(({ path, mark }) => [plain(path), mark]));
    this.ports = ports;
    this.index();
  }

  /** Sorts the processes, from what the last look at them found. */
  look(processes: Iterable<Known>, now: number) {
    const all = new Map([...processes].map((one) => [one.pid, one]));
    this.locate(all, now);
    this.sort(all);
    if (now - this.socketsAt >= SOCKETS_EVERY) {
      this.socketsAt = now;
      this.dependencies = this.connections(all);
      this.sort(all);
    }
    // Both halves are needed before an answer can be trusted.
    if (this.links.entries.length) this.ready = true;
    this.index();
  }

  private locate(all: Map<number, Known>, now: number) {
    const again = now - this.cwdsAt >= CWD_EVERY;
    if (again) this.cwdsAt = now;
    const next = new Map<number, Whereabouts>();
    for (const one of all.values()) {
      if (one.uid !== this.uid || one.pid <= 1) continue;
      const known = this.where.get(one.pid);
      const same = known?.startedAt === one.startedAt;
      next.set(one.pid, same && !again ? known : { startedAt: one.startedAt, cwd: this.options.table.cwd(one.pid), script: same ? known.script : this.script(one.pid, one.path) });
    }
    this.where = next;
  }

  private script(pid: number, path: string | null): string | null {
    if (!path || !INTERPRETER.test(basename(path))) return null;
    const script = this.options.table.args(pid).slice(1).find((arg) => !arg.startsWith("-"));
    if (!script) return null;
    if (isAbsolute(script)) return script;
    return script.includes("/") ? resolve(this.options.table.cwd(pid) ?? "/", script) : null;
  }

  /** The reason a process has by itself, whoever started it. */
  private own(pid: number, path: string | null, where: Pick<Whereabouts, "cwd" | "script"> | undefined): Mark | null {
    for (const place of [path, where?.cwd, where?.script]) {
      const tree = place ? treeOf(this.links.trees, place) : null;
      if (tree) return { code: tree.entry.to === "floor" || tree.entry.id.startsWith("project:") ? "running_from_project" : "t3_tree", reason: `Runs from ${tree.what}`, guardedId: tree.entry.id };
    }
    const installed = path && this.installed.get(plain(path));
    if (installed) return installed;
    const kept = path && this.kept.find(({ kind, key }) => kind === "path" && within(plain(path), plain(key)));
    return kept ? markOf(kept) : null;
  }

  private sort(all: Map<number, Known>) {
    const marks = new Map<number, Mark>();
    const entries = new Map<string, Guarded>();
    const put = (pid: number, mark: Mark) => {
      const old = marks.get(pid);
      if (!old || rank(mark.code) < rank(old.code)) marks.set(pid, mark);
    };

    for (const { pid, command, path, uid } of all.values()) {
      if (pid === this.self) put(pid, selfMark);
      else if (pid <= 1 || essential({ command, path, uid }, this.uid)) put(pid, macMark);
      else if (uid === this.uid) {
        const mark = this.own(pid, path, this.where.get(pid));
        if (mark) put(pid, mark);
      }
    }
    // What launchd runs for a protected launch agent, wherever that is.
    for (const { label, pid } of this.options.place().jobs) {
      const mark = pid && all.get(pid)?.parent === 1 && this.labels.get(label.toLowerCase());
      if (mark) put(pid, mark);
    }
    // Still the same process as before, but its parent ended, so nothing else says so any more.
    for (const [pid, { startedAt, mark }] of this.pids) {
      if (mark.code === "descendant" && all.get(pid)?.startedAt === startedAt && this.links.trees.length) put(pid, mark);
    }

    // What they started, and what that started.
    const children = Map.groupBy(all.values(), ({ parent }) => parent);
    const queue = [...marks].filter(([pid, { code }]) => STARTS.includes(code) || pid === this.self).map(([pid]) => pid);
    const seen = new Set(queue);
    for (const pid of queue) {
      const mark = marks.get(pid)!;
      for (const child of children.get(pid) ?? []) {
        if (child.pid <= 1 || seen.has(child.pid)) continue;
        put(child.pid, { code: "descendant", reason: `Started by ${all.get(pid)!.name}, which is protected`, guardedId: mark.guardedId });
        seen.add(child.pid);
        queue.push(child.pid);
      }
    }
    // And what started them: quitting a terminal ends what runs in it.
    for (const pid of queue) {
      let child = all.get(pid)!;
      for (let at = all.get(child.parent); at && at.pid > 1 && at.command !== "loginwindow" && !marks.has(at.pid); at = all.get(at.parent)) {
        const entry = this.needed(at, `It started ${child.name}, which is protected`);
        entries.set(entry.id, entry);
        put(at.pid, { code: "ancestor", reason: entry.why, guardedId: entry.id });
        child = at;
      }
    }
    for (const { pid, startedAt, mark, entry } of this.dependencies) {
      if (all.get(pid)?.startedAt !== startedAt || marks.has(pid)) continue;
      put(pid, mark);
      entries.set(entry.id, entry);
    }

    // An app is protected as a whole: quitting it ends all of its processes.
    const apps = new Map<string, Mark>();
    for (const [pid, mark] of marks) {
      const { app, name } = all.get(pid)!;
      if (!app || mark.code === "always" || treeOf(this.links.trees, app) || apps.has(app)) continue;
      const entry = entries.get(`needs:${app}`) ?? this.needed({ app, path: app, name: basename(app, ".app") }, `${name} is part of it, and protected`);
      if (!entries.has(entry.id)) entries.set(entry.id, entry);
      apps.set(app, { code: mark.code === "ancestor" ? "ancestor" : "runtime_dependency", reason: entry.why, guardedId: entry.id });
    }
    const manual = new Map(this.kept.filter(({ kind }) => kind === "app").map((kept) => [kept.key.toLowerCase(), kept]));
    for (const one of all.values()) {
      if (!one.app || one.uid !== this.uid) continue;
      const kept = manual.size ? manual.get(this.options.bundleId(one.app)?.toLowerCase() ?? "") : undefined;
      const mark = kept ? markOf(kept) : apps.get(one.app);
      if (mark) put(one.pid, mark);
    }

    // The programs that protected processes run, such as bun. Other processes may run them too.
    const tools = new Map<string, Mark>();
    for (const [pid, mark] of marks) {
      const { path, app, name } = all.get(pid)!;
      if (!path || app || mark.code === "always" || mark.code === "ancestor" || isApple(path) || treeOf(this.links.trees, path) || tools.size >= 64) continue;
      if (!tools.has(path)) tools.set(path, { code: "toolchain", reason: `${name} runs from it, and is protected`, guardedId: mark.guardedId });
    }

    this.pids = new Map([...marks].map(([pid, mark]) => [pid, { startedAt: all.get(pid)!.startedAt, mark }]));
    this.running = {
      entries: [...entries.values()].filter(({ id }) => id !== "t3"),
      files: [...tools].map(([path, mark]) => ({ path, mark, fileOnly: true })),
      apps: [...apps].map(([path, mark]) => ({ path, mark })),
    };
  }

  private needed({ app, path, name }: Pick<Known, "app" | "path" | "name">, why: string): Guarded {
    const t3 = app && basename(app).startsWith("T3 Code") && this.links.entries.find(({ id }) => id === "t3");
    if (t3) return t3;
    const tailscale = /tailscale/i.test(basename(app ?? name));
    return { id: `needs:${tailscale ? "tailscale" : (app ?? path ?? name)}`, name: tailscale ? "Tailscale" : app ? basename(app, ".app") : name, to: tailscale ? "service" : "process", why, manual: false };
  }

  /** Programs that protected ones are connected to, but not those connected to them. */
  private connections(all: Map<number, Known>): Dependency[] {
    const { table } = this.options;
    const { listeners } = this.options.place();
    const found = new Map<number, Dependency>();
    const add = (pid: number | null, why: string, mayBeRoot = false) => {
      const one = all.get(pid ?? 0);
      if (!one || one.pid <= 1 || found.has(one.pid) || this.pids.has(one.pid) || !one.path || isApple(one.path) || (one.uid !== this.uid && !mayBeRoot)) return;
      const entry = this.needed(one, why);
      found.set(one.pid, { pid: one.pid, startedAt: one.startedAt, entry, mark: { code: "runtime_dependency", reason: why, guardedId: entry.id } });
    };
    const mine = [...this.pids].filter(([pid, { mark }]) => all.get(pid)?.uid === this.uid && (STARTS.includes(mark.code) || mark.code === "ancestor" || pid === this.self));
    const sockets = new Map<string, string>();
    for (const [pid] of mine) {
      const { name } = all.get(pid)!;
      for (const socket of table.sockets(pid)) {
        if (socket.kind === "connected" && socket.near) for (const { port, pid: owner } of listeners) port === socket.to && add(owner, `${name} is connected to it, and protected`);
        if (socket.kind === "unix" && socket.peer && !SYSTEM_SOCKET.test(socket.peer) && !treeOf(this.links.trees, socket.peer)) sockets.set(socket.peer, name);
      }
    }
    if (sockets.size) {
      for (const one of all.values()) {
        if (one.uid !== this.uid || this.pids.has(one.pid) || !one.path || isApple(one.path)) continue;
        for (const socket of table.sockets(one.pid)) if (socket.kind === "unix" && sockets.has(socket.path)) add(one.pid, `${sockets.get(socket.path)} is connected to it, and protected`);
      }
    }
    // Tailscale brings the owner to compAIny from their other devices.
    const reached = listeners.find(({ port, pid }) => this.ports.includes(port) && (pid === this.self || STARTS.includes(this.pids.get(pid ?? 0)?.mark.code as Why)));
    if (reached) for (const one of all.values()) if (/^(io\.tailscale|tailscale)/i.test(one.command) || one.path?.includes("/Tailscale.app/")) add(one.pid, `${all.get(reached.pid ?? 0)?.name ?? "compAIny"} is reached through it`, true);
    return [...found.values()];
  }

  private index() {
    const [paths, bundles, labels] = [new Map<string, { mark: Mark; fileOnly: boolean }>(), new Map<string, Mark>(), new Map<string, Mark>()];
    const addPath = (path: string, mark: Mark, fileOnly = false) => {
      const old = paths.get(plain(path));
      if (!old || rank(mark.code) < rank(old.mark.code) || (old.fileOnly && !fileOnly)) paths.set(plain(path), { mark, fileOnly });
    };
    for (const path of ESSENTIAL_PATHS) addPath(path, macMark);
    for (const { path, entry, what } of this.links.trees) addPath(path, { code: "t3_tree", reason: `Part of ${what}`, guardedId: entry.id });
    for (const { path, mark } of this.links.files) addPath(path, mark);
    for (const { label, mark } of this.links.labels) labels.set(label.toLowerCase(), mark);
    for (const kept of this.kept) {
      if (kept.kind === "path") addPath(kept.key, markOf(kept));
      else (kept.kind === "app" ? bundles : labels).set(kept.key.toLowerCase(), markOf(kept));
    }
    for (const { path, mark, fileOnly } of this.running.files) addPath(path, mark, fileOnly);
    for (const { path, mark } of this.running.apps) {
      addPath(path, mark);
      const id = this.options.bundleId(path)?.toLowerCase();
      if (id && !bundles.has(id)) bundles.set(id, mark);
    }
    Object.assign(this, { paths, bundles, labels });
  }

  // ---- Asking

  /**
   * Why something is protected, or null. Ask it right before doing anything: about a process that
   * is newer than the last look, it asks macOS itself.
   */
  protects(target: Target): Mark | null {
    return this.ready ? this.find(target) : (this.find(target) ?? earlyMark);
  }

  /** The same for showing: before the first look, nothing is said. */
  find(target: Target): Mark | null {
    if (target.kind === "process") return this.process(target.pid, target.startedAt);
    if (target.kind === "path") return this.path(target.path);
    if (target.kind === "app") {
      const id = target.bundleId.toLowerCase();
      return (ESSENTIAL_APPS.has(id) ? macMark : this.bundles.get(id)) ?? (target.path ? this.program(target.path) : null);
    }
    return this.labels.get(target.label.toLowerCase()) ?? (target.plist ? this.path(target.plist) : null) ?? (target.program ? this.program(target.program) : null);
  }

  /** What the last look at the processes said about this one. Cheap enough for whole lists. */
  known(pid: number): Mark | null {
    return this.pids.get(pid)?.mark ?? null;
  }

  /** Where a program is says something about it only when it's more than a tool that others use too. */
  private program(path: string): Mark | null {
    for (const one of spellings(path)) {
      for (let at = plain(one); ; at = dirname(at)) {
        const found = this.paths.get(at);
        if (found && !found.fileOnly) return found.mark;
        if (at === dirname(at)) break;
      }
    }
    return null;
  }

  private path(path: string): Mark | null {
    const above = this.program(path);
    if (above) return above;
    // Moving or cleaning a folder takes along what's in it.
    let best: Mark | null = null;
    for (const one of spellings(path)) for (const [at, { mark }] of this.paths) if (within(at, plain(one)) && (!best || rank(mark.code) < rank(best.code))) best = mark;
    return best && { ...best, reason: this.paths.has(plain(path)) ? best.reason : `Has something protected in it: ${best.reason[0]!.toLowerCase()}${best.reason.slice(1)}` };
  }

  private process(pid: number, startedAt?: number): Mark | null {
    if (pid <= 1) return macMark;
    const { table } = this.options;
    const first = table.one(pid);
    // Another process has the pid now, so nothing is known about the one that was meant. It's gone.
    if (!first || (startedAt !== undefined && first.startedAt !== startedAt)) return null;
    for (let at: Proc | null = first, hops = 0; at && at.pid > 1 && hops < 48; at = table.one(at.parent), hops++) {
      const known = this.pids.get(at.pid);
      const mark = known?.startedAt === at.startedAt ? known.mark : this.fresh(at);
      if (mark && at === first) return mark;
      if (mark && (STARTS.includes(mark.code) || at.pid === this.self)) return { code: "descendant", reason: `Started by ${at.command}, which is protected`, guardedId: mark.guardedId };
    }
    return this.member(first);
  }

  private fresh({ pid, uid, command }: Proc): Mark | null {
    const path = this.options.table.path(pid);
    if (pid === this.self) return selfMark;
    if (essential({ command, path, uid }, this.uid)) return macMark;
    if (uid !== this.uid) return null;
    return this.own(pid, path, { cwd: this.options.table.cwd(pid), script: this.script(pid, path) });
  }

  /** A new process of a protected app. */
  private member({ pid }: Proc): Mark | null {
    const path = this.options.table.path(pid);
    const app = path && appOf(path);
    return app ? (this.program(app) ?? this.bundles.get(this.options.bundleId(app)?.toLowerCase() ?? "") ?? null) : null;
  }

  // ---- For the room

  entries(): Guarded[] {
    const kept = this.kept.map(({ id, name, why }): Guarded => ({ id, name, to: "process", why, manual: true }));
    return [...this.links.entries, ...this.running.entries, ...kept, MAC];
  }

  /** The protected folders. */
  folders = (): string[] => [...this.links.trees.map(({ path }) => path), ...this.kept.flatMap(({ kind, key }) => (kind === "path" ? [key] : []))];

  suggested(): Suggested[] {
    return this.open().map(({ id, name, why }) => ({ id, name, why }));
  }
  private open(): Kept[] {
    return this.links.suggested.filter(({ kind, key }) => (kind === "app" ? !this.bundles.has(key.toLowerCase()) : !this.program(key)));
  }

  /** Adds what the owner wants protected, or a suggestion they confirmed. */
  add(request: GuardRequest): Guarded {
    const kept = "confirm" in request ? this.open().find(({ id }) => id === request.confirm) : manual(request.add, this.options.place().home);
    if (!kept) throw new Refusal("That suggestion isn't there any more.", 404);
    this.options.kept.add(kept);
    this.kept = this.options.kept.all();
    this.index();
    return this.entries().find(({ id }) => id === kept.id)!;
  }

  remove(id: string) {
    if (!this.options.kept.remove(id)) throw new Refusal(this.entries().some((entry) => entry.id === id) ? "The basement worked this one out itself, so it can't be taken away." : "That isn't in the protected set.", 404);
    this.kept = this.options.kept.all();
    this.index();
  }
}

const markOf = ({ id, why }: Kept): Mark => ({ code: "manual", reason: why, guardedId: id });

function manual({ name, path, bundleId, label }: Extract<GuardRequest, { add: unknown }>["add"], home: string): Kept {
  const given = [path && (["path", expand(home, path)] as const), bundleId && (["app", bundleId] as const), label && (["startup", label] as const)].filter((one) => !!one);
  if (given.length !== 1) throw new Refusal("Say one thing to protect: a path, an app's bundle id or a startup item's label.", 400);
  const [kind, key] = given[0]!;
  if (kind === "path" && !isAbsolute(key)) throw new Refusal("Give the whole path, starting with / or ~/.", 400);
  return { id: `${kind}:${key}`, kind, key, name, why: "You added it" };
}

/** A path as it's written, and where it leads. */
function spellings(path: string): string[] {
  try {
    return [...new Set([path, realpathSync(path)])];
  } catch {
    return [path];
  }
}
