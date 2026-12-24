// Keeps the basement up to date, as connection.ts does: its events, what is measured every
// few seconds, and a new look at whatever the server says has changed.
import { BASEMENT, type BasementEventBody, type BasementSnapshot } from "../../shared/basement.ts";
import type { ServerMessage } from "../../shared/types.ts";
import { applyEvent, applyLive, change, refresh, type BasementState, type Part } from "./basement.ts";
import { Connection, type ConnectionDeps, type View } from "./connection.ts";

export type BasementView = View<BasementState>;
export interface BasementDeps extends ConnectionDeps {
  fetchSnapshot(): Promise<BasementSnapshot>;
}

export class BasementConnection extends Connection<BasementState> {
  /** What has to be looked at again, also after a look that failed. */
  private due = new Set<Part>();
  private looking = false;

  constructor(private deps: BasementDeps) {
    super(BASEMENT, deps);
  }

  protected load = () => this.deps.fetchSnapshot();
  protected positionOf = (state: BasementState) => state.seq;
  protected override onLoaded() {
    this.due.clear();
  }

  /** Show what the server sent back without waiting for its event. */
  put = (body: BasementEventBody) => {
    const { state } = this.getView();
    if (state) this.set({ state: change(state, body) });
  };

  protected receive(message: Exclude<ServerMessage, { type: "error" }>) {
    const { state } = this.getView();
    if (!state) return;
    if (message.type === "basement.live") {
      this.set({ state: applyLive(state, message.live) });
      // One that failed is tried again now that the server is heard from.
      return void this.look();
    }
    const next = applyEvent(state, message.event);
    if (next === state) return;
    this.set({ state: next });
    const { body } = message.event;
    if (body.type !== "basement.changed") return;
    for (const part of body.parts) this.due.add(part);
    void this.look();
  }

  /** One look at a time. What changes during one gets another. */
  private async look() {
    if (this.looking || this.due.size === 0) return;
    const { run } = this;
    const parts = [...this.due];
    this.due.clear();
    this.looking = true;
    const snapshot = await this.deps.fetchSnapshot().catch(() => null);
    this.looking = false;
    const { state } = this.getView();
    if (!snapshot || run !== this.run || !state) return void parts.forEach((part) => this.due.add(part));
    this.set({ state: refresh(state, snapshot, parts) });
    void this.look();
  }
}
