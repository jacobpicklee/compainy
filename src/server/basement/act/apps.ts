// The apps that run, as macOS sees them, and when each was last in front. macOS doesn't keep that,
// so it's noted while it's watched: an app that was never seen in front counts from when it was
// first seen running.
import { messageOf } from "../../errors.ts";
import type { Store } from "../../store.ts";
import type { RunningApp } from "../helper/index.ts";
import { HelperMissing, type Hands } from "../ops/index.ts";
import { Beat } from "../observe/beat.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const EVERY = 15_000;
/** While the helper can't be built. Installing the tools for it takes a while. */
const LATER = 10 * MINUTE;
const KEEP = 30 * 24 * HOUR;
const ACTIVE_S = 600;
const KEY = "basement.front";

export class AppWatch {
  /** By process number. */
  private running = new Map<number, RunningApp>();
  private front: Record<string, number>;
  private savedAt = 0;
  private idleSeconds: number | null = null;
  private beat: Beat;
  /** Why the helper doesn't work, null when it does, undefined before it was asked. */
  problem: string | null | undefined;

  constructor(private options: { store: Store; hands: Hands; now: () => number }) {
    this.front = options.store.get(KEY) ?? {};
    this.beat = new Beat(() => (this.problem ? LATER : EVERY), () => this.look());
  }

  start = () => this.beat.start(1000);
  stop() {
    this.beat.stop();
    this.save();
  }

  async look() {
    const { hands, now } = this.options;
    try {
      const apps = await hands.apps();
      this.idleSeconds = (await hands.screen()).idleSeconds;
      this.problem = null;
      this.running = new Map(apps.map((app) => [app.pid, app]));
    } catch (error) {
      if (!(error instanceof HelperMissing) && this.problem === undefined) console.error("The basement's helper doesn't answer:", error);
      this.problem = messageOf(error);
      this.running.clear();
      this.idleSeconds = null;
      return;
    }
    const at = now();
    for (const { bundleId, front } of this.running.values()) if (bundleId && (front || !this.front[bundleId])) this.front[bundleId] = at;
    if (at - this.savedAt >= 5 * MINUTE) this.save();
  }

  private save() {
    const { store, now } = this.options;
    const there = new Set([...this.running.values()].map(({ bundleId }) => bundleId));
    this.savedAt = now();
    this.front = Object.fromEntries(Object.entries(this.front).filter(([id, at]) => there.has(id) || at > now() - KEEP));
    store.set(KEY, this.front);
  }

  /** The app that this process is. Only one with windows can be in front, so of the others in the menu bar nothing is said about that. */
  app(pid: number, startedAt: number): { bundleId: string | null; windows: boolean; idleHours: number | null } | null {
    const app = this.running.get(pid);
    if (!app || app.kind === "background" || Math.floor(app.startedUs / 1000) !== startedAt) return null;
    return { bundleId: app.bundleId, windows: app.kind === "app", idleHours: app.bundleId ? (this.idleHours()[app.bundleId] ?? null) : null };
  }

  idleHours(): Record<string, number> {
    const at = this.options.now();
    return Object.fromEntries([...this.running.values()].flatMap(({ bundleId, kind }) => (kind === "app" && bundleId && this.front[bundleId] ? [[bundleId, Math.max(0, at - this.front[bundleId]!) / HOUR]] : [])));
  }

  /** Null where it isn't known. */
  ownerActive = (): boolean | null => (this.idleSeconds === null ? null : this.idleSeconds < ACTIVE_S);
}
