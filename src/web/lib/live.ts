// Keeps one company up to date, as connection.ts does. Without a company it only listens for
// the engine's status.
import type { CompanyEvent, CompanySnapshot, EngineStatus, EventBody, ServerMessage } from "../../shared/types.ts";
import { Connection, type ConnectionDeps, type View } from "./connection.ts";
import { applyEvent, applyReply, feedFromHistory, fromSnapshot, type CompanyState } from "./state.ts";

export { backoff } from "./connection.ts";
export type LiveView = View<CompanyState>;

export interface LiveDeps extends ConnectionDeps {
  fetchSnapshot(companyId: string): Promise<CompanySnapshot>;
  fetchHistory(companyId: string, after: number, limit: number): Promise<CompanyEvent[]>;
  fetchStatus(): Promise<EngineStatus>;
  onStatus(status: EngineStatus): void;
}

const HISTORY = 300;

export class Live extends Connection<CompanyState> {
  constructor(readonly companyId: string | null, private deps: LiveDeps) {
    super(companyId, deps);
  }

  protected load = async (companyId: string) => fromSnapshot(await this.deps.fetchSnapshot(companyId));
  protected positionOf = (state: CompanyState) => state.lastSeq;

  /** Show what the server sent back without waiting for its event. */
  put = (body: EventBody) => {
    const { state } = this.getView();
    if (body.type === "engine.status") this.deps.onStatus(body.status);
    else if (state) this.set({ state: applyReply(state, body) });
  };

  protected override onLoaded(state: CompanyState) {
    void this.loadHistory(state.company!.id, state.lastSeq);
  }

  protected override onOpen() {
    const { run } = this;
    // Status changes are not stored, so one may have been missed.
    this.deps.fetchStatus().then((status) => run === this.run && this.deps.onStatus(status), () => {});
  }

  protected receive(message: Exclude<ServerMessage, { type: "error" }>) {
    // The basement's measurements are for the basement's own page.
    if (message.type !== "event") return;
    const { event } = message;
    const { state: old } = this.getView();
    if (event.body.type === "engine.status") this.deps.onStatus(event.body.status);
    else if (old && event.companyId === this.companyId) {
      const state = applyEvent(old, event);
      if (state !== old) this.set({ state });
    }
  }

  /** Older activity is nice to have, so a failure here is not shown as an error. */
  private async loadHistory(companyId: string, lastSeq: number) {
    const { run } = this;
    const events = await this.deps.fetchHistory(companyId, Math.max(0, lastSeq - HISTORY), HISTORY).catch(() => []);
    const { state } = this.getView();
    if (run !== this.run || !state) return;
    const older = feedFromHistory(events.filter((event) => event.seq <= lastSeq));
    this.set({ state: { ...state, feed: [...state.feed, ...older] } });
  }
}
