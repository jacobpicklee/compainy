// Acting safely: joins the policy, which decides, and the hands, which do it, with work orders, the
// logbook, undo, rules and the notebook. The whole of it hangs on `Basement.acting`.
//
// Everything goes one way in: `propose` for the tech, `act` for the owner's clicks, `undo`. What is
// allowed runs in one line, what needs the owner becomes a work order, and `answer` is for both
// the room and Discord.
import { join } from "node:path";
import type { ActRequest, BasementEventBody, BasementSnapshot, Mode, Process, StartupItem, WorkOrder } from "../../../shared/basement.ts";
import { BASEMENT } from "../../../shared/basement.ts";
import type { Store } from "../../store.ts";
import { Beat } from "../observe/beat.ts";
import type { Part } from "../observe/inventory.ts";
import type { Hands } from "../ops/index.ts";
import type { GuardedSet, Machine } from "../policy/index.ts";
import { AppWatch } from "./apps.ts";
import { Line } from "./line.ts";
import { type Entry, Logbook } from "./logbook.ts";
import { type Around, envOf, guardedSet } from "./look.ts";
import { Notebook } from "./notebook.ts";
import { Orders } from "./orders.ts";
import { permissions } from "./permissions.ts";
import { Records } from "./records.ts";
import { Runbook } from "./runbook.ts";
import { Scans } from "./scans.ts";
import { Situation } from "./state.ts";
import { type Job, Tables } from "./tables.ts";

export type { Entry } from "./logbook.ts";
export type { Around } from "./look.ts";
export type { From, Proposed } from "./orders.ts";

const SECOND = 1000, HOUR = 3_600_000, DAY = 24 * HOUR;
/** Kinds of storage that each action changes. */
const TOUCHES: Partial<Record<Job["prepared"]["action"], string[]>> = {
  files_trash: ["trash", "old_installers", "large_old_files"],
  files_put_back: ["trash", "old_installers", "large_old_files"],
  leftovers_quarantine: ["app_leftovers_library"],
  daemon_remove: ["app_leftovers_library"],
  quarantine_restore: ["app_leftovers_library"],
  snapshot_delete: ["apfs_snapshots"],
};

export interface ActingOptions {
  store: Store;
  /** compAIny's data folder. */
  data: string;
  /** The owner's home folder, as a real path. */
  home: string;
  hands: Hands;
  around: Around;
  machine: () => Omit<Machine, "idleHours" | "ownerActive">;
  /** Startup items have to be looked at again. */
  startupChanged: () => void;
  changed: (part: Part) => void;
  now?: () => number;
}

type Shown = Pick<BasementSnapshot, "mode" | "paused" | "reclaimable" | "cage" | "refusals" | "rules" | "orders" | "happenings" | "audit" | "notebook" | "notices" | "settings" | "permissions">;

export class Acting {
  readonly notebook: Notebook;
  readonly rules: Runbook;
  readonly records: Records;
  readonly logbook: Logbook;
  private tables: Tables;
  private orders: Orders;
  private line: Line;
  private situation: Situation;
  private scans: Scans;
  private apps: AppWatch;
  private beats: Beat[];
  private cageTold = "";
  private stopped = false;
  private now: () => number;

  constructor(private options: ActingOptions) {
    const { store, data, home, hands, around, now = Date.now, changed } = options;
    this.now = now;
    const own = join(data, "basement");
    const env = envOf(home, data);
    const guarded = (): GuardedSet => guardedSet(around);
    const tables = (this.tables = new Tables(store));
    const logbook = (this.logbook = new Logbook({ store, home, anchors: join(own, "logbook-anchors.log"), now }));
    const records = (this.records = new Records({ tables, logbook, now }));
    const runbook = (this.rules = new Runbook({ tables, records, env, guarded, now }));
    this.notebook = new Notebook({ tables, records, now });
    this.apps = new AppWatch({ store, hands, now });
    const machine = (): Machine => ({ ...options.machine(), idleHours: this.apps.idleHours(), ownerActive: this.apps.ownerActive() });
    const situation = (this.situation = new Situation({ tables, records, runbook, hands, env, guarded, machine, now }));
    this.line = new Line({ tables, records, logbook, hands, around, guarded, situation, now, update: (id) => this.orders.update(id), after: (job) => this.after(job), listFile: join(own, "background-items.txt") });
    this.orders = new Orders({ tables, records, logbook, runbook, hands, around, env, situation, line: this.line, now });
    this.scans = new Scans({ hands, changed, now });
    this.beats = [new Beat(() => 5 * SECOND, () => this.expire()), new Beat(() => DAY, () => this.daily())];
  }

  /** `delay`: before the first scan of the storage. */
  start({ delay }: { delay?: number } = {}) {
    this.cageTold = JSON.stringify(this.options.hands.cage());
    this.apps.start();
    this.scans.start(delay);
    this.beats[1]!.start(60 * SECOND);
    this.beats[0]!.start();
    void this.pickUp().catch((error) => console.error("The basement couldn't pick up where it was:", error));
  }

  /** Goes on where the last run ended. Not before it's known what is protected: until then everything is, and every rule would be turned off. */
  private async pickUp() {
    while (!this.stopped && !(await this.options.around.ready())) await Bun.sleep(200);
    if (this.stopped) return;
    this.rules.check();
    await this.line.recover();
  }

  async stop() {
    this.stopped = true;
    for (const beat of this.beats) beat.stop();
    this.apps.stop();
    await Promise.all([this.line.stop(), this.scans.stop()]);
    await this.options.hands.stop();
  }

  private expire() {
    this.orders.expire();
    this.rules.expire();
  }

  private daily() {
    const wrong = this.logbook.verify();
    if (wrong) this.records.notice("crit", `The logbook isn't as it was written. ${wrong}`);
    // Noted only while it's right: otherwise the change would be sealed in.
    else this.logbook.tidy();
    this.tables.prune(this.now());
  }

  // ---- Asking for something

  /**
   * For the tech's tools. Says what became of each action: done already, waiting for the owner, or
   * refused with why. `turn` is the id of the tech's turn, `ownerStarted` whether the owner began it
   * by saying something. How a waiting order went comes as a `basement.order` event: see `listen`.
   */
  propose = (requests: ActRequest["items"], { why, turn, ownerStarted, signal }: { why: string; turn: string; ownerStarted: boolean; signal?: AbortSignal }) =>
    this.orders.propose(requests, { asker: { who: "tech", ownerStarted }, why, turn, ...(signal && { signal }) });
  /** The tech's own that wait for the owner. */
  waiting = () => this.orders.waiting();
  /** The latest work orders, oldest first. */
  recent = () => this.orders.shown();
  withdraw: Orders["withdraw"] = (...args) => this.orders.withdraw(...args);
  dropAutomatic: Orders["dropAutomatic"] = (...args) => this.orders.dropAutomatic(...args);

  /** The owner's own click in the room. Throws a Refusal with the reason. */
  async act({ items, override = false }: ActRequest, { loopback }: { loopback: boolean }): Promise<WorkOrder> {
    const { ran, waiting } = await this.orders.propose(items, { asker: { who: "owner", via: "basement", loopback }, override });
    return (ran ?? waiting[0])!;
  }

  order = (id: string) => this.orders.get(id);
  /** The owner's answer, from the room or Discord. */
  answer: Orders["answer"] = (...args) => this.orders.answer(...args);
  /** Only for the room's own request. Overwrites the password. */
  answerWithPassword: Orders["answerWithPassword"] = (...args) => this.orders.answerWithPassword(...args);
  undo: Orders["undo"] = (...args) => this.orders.undo(...args);

  /** Hears every change once it's stored: work orders, notices, rules, the mode. Returns how to stop. */
  listen(listener: (body: BasementEventBody) => void): () => void {
    return this.options.store.onCommit((events) => {
      for (const { companyId, body } of events) if (companyId === BASEMENT) listener(body as BasementEventBody);
    });
  }

  /** A row for a tool call of the tech, or anything else he did. */
  log = (entry: Omit<Entry, "kind">) => this.logbook.write({ kind: "tool", ...entry });

  setMode(change: { mode?: Mode; paused?: boolean }, via: "basement" | "discord") {
    this.records.setMode(change, via);
    if (!this.records.paused() && !this.stopped) void this.line.resume();
  }

  // ---- What follows from an action

  private after({ prepared: { action, params } }: Job) {
    if (this.stopped) return;
    this.tellCage();
    if (action.startsWith("startup_") || action === "daemon_remove" || action === "quarantine_restore") this.options.startupChanged();
    const kinds = action === "storage_clean" ? (params as { categoryIds: string[] }).categoryIds : TOUCHES[action];
    if (kinds) void this.scans.scan(kinds);
    if (action.startsWith("app_")) void this.apps.look();
  }

  private tellCage() {
    const cage = this.options.hands.cage();
    const told = JSON.stringify(cage);
    if (told === this.cageTold) return;
    this.cageTold = told;
    this.records.emit({ type: "basement.cage", cage });
  }

  // ---- For the snapshot

  shown(): Shown {
    const { hands, home } = this.options;
    const { records } = this;
    return {
      mode: records.mode(),
      paused: records.paused(),
      reclaimable: hands.storage?.reclaimable() ?? [],
      cage: hands.cage(),
      refusals: records.refusals(),
      rules: this.rules.view(),
      orders: this.orders.shown(),
      happenings: records.happenings(),
      audit: this.logbook.read(),
      notebook: this.notebook.all(),
      notices: records.notices(),
      settings: records.settings(),
      permissions: permissions({ home, helper: this.apps.problem, admin: this.situation.admin() }),
    };
  }

  /** With what only the helper knows: which processes are apps, and since when nobody looked at them. */
  withApp(process: Process): Process {
    const app = this.apps.app(process.pid, process.startedAt);
    return app ? { ...process, kind: app.windows && process.kind !== "system" ? "app" : process.kind, bundleId: app.bundleId ?? process.bundleId, idleHours: app.idleHours } : process;
  }

  /** What the basement turned off isn't among macOS's startup items any more, but can be turned on from the cage. */
  withTurnedOff(items: StartupItem[]): StartupItem[] {
    const there = new Set(items.map(({ id }) => id));
    const off = this.options.hands.turnedOff().filter(({ label }) => !there.has(label));
    return [
      ...items,
      ...off.map(({ label, name, login, program }): StartupItem => ({ id: label, name, kind: login ? "login_item" : "launch_agent", program, on: false, from: "app", protected: null, orphan: false, root: false, disabledHere: true })),
    ];
  }

  async rescan(parts: Part[]) {
    if (parts.includes("cage")) this.tellCage();
    if (parts.includes("reclaimable")) await this.scans.scan(undefined, true);
  }
}
