// Acting on the pretend Mac, with a protected set that says what the test wants.
import { rmSync } from "node:fs";
import type { ActionRequest, BasementEventBody } from "../../../shared/basement.ts";
import { tempFolder } from "../../engine/testing.ts";
import { Store } from "../../store.ts";
import type { Target } from "../observe/guard.ts";
import { type PretendMac, pretendMac, typed } from "../ops/pretend.ts";
import { Acting } from "./index.ts";

export class Desk {
  mac: PretendMac;
  folder = tempFolder();
  store: Store;
  acting!: Acting;
  events: BasementEventBody[] = [];
  /** What is protected: bundle ids, labels, paths and process numbers. */
  protect = new Set<string>();
  building = false;
  ready = true;
  private shared: boolean;
  looks = 0;

  /** With a store of somebody else, who closes it. */
  constructor({ dryRun = false, store }: { dryRun?: boolean; store?: Store } = {}) {
    this.shared = Boolean(store);
    this.store = store ?? new Store(this.folder);
    this.mac = pretendMac({ dryRun });
    this.open();
  }

  /** As after a start. */
  open() {
    const { mac, store } = this;
    const key = (target: Target) => (target.kind === "app" ? target.bundleId : target.kind === "process" ? String(target.pid) : target.kind === "path" ? target.path : target.label);
    this.acting = new Acting({
      store, data: mac.data, home: mac.home, hands: mac.hands, now: () => mac.state.now,
      around: {
        ready: async () => this.ready,
        fresh: () => void this.looks++,
        protects: (target) => (this.protect.has(key(target)) ? { code: "manual", reason: "You added it", guardedId: "g" } : null),
        nameOf: () => "Precious",
        folders: () => [],
      },
      machine: () => ({ diskFree: 100e9, diskFreeShare: 0.2, swap: 0, pressure: "normal", protectedBuild: this.building }),
      startupChanged: () => {},
      changed: () => {},
    });
    this.acting.listen((event) => this.events.push(event));
  }

  of<T extends BasementEventBody["type"]>(type: T) {
    return this.events.filter((event): event is Extract<BasementEventBody, { type: T }> => event.type === type);
  }

  tech = (request: ActionRequest | ActionRequest[], turn = "t1") => this.acting.propose([request].flat(), { why: "It hasn't been used.", turn, ownerStarted: true });
  click = (request: ActionRequest | ActionRequest[], more = {}) => this.acting.act({ items: [request].flat(), ...more }, { loopback: true });
  password = (id: string, rev: number, text?: string, items?: string[]) => this.acting.answerWithPassword(id, typed(text), { rev, ...(items && { items }) }, { via: "basement" });
  /** The rows of the logbook, the oldest first. */
  rows = () => this.acting.logbook.read().reverse();

  async close() {
    await this.acting.stop();
    if (!this.shared) this.store.close();
    this.mac.stop();
    rmSync(this.folder, { recursive: true, force: true });
  }
}

export const quit = (bundleId: string): ActionRequest => ({ action: "app_quit", params: { bundleId } });
export const trash = (...paths: string[]): ActionRequest => ({ action: "files_trash", params: { paths } });
export const FLUSH: ActionRequest = { action: "dns_flush", params: {} };
