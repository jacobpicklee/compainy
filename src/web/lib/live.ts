// Keeps one company up to date: snapshot, then events from lastSeq, and after a
// lost connection, the events that were missed. Without a company it only
// listens for the engine's status.
import type { ClientMessage, CompanyEvent, CompanySnapshot, EngineStatus, EventBody, ServerMessage } from "../../shared/types.ts";
import { applyEvent, applyReply, feedFromHistory, fromSnapshot, type CompanyState } from "./state.ts";

export type Link = "connecting" | "live" | "lost";

export interface LiveView {
  state: CompanyState | null;
  link: Link;
  /** Why the company couldn't be loaded. */
  error: { text: string; missing: boolean } | null;
}

export interface LiveDeps {
  fetchSnapshot(companyId: string): Promise<CompanySnapshot>;
  fetchHistory(companyId: string, after: number, limit: number): Promise<CompanyEvent[]>;
  fetchStatus(): Promise<EngineStatus>;
  openSocket(): Pick<WebSocket, "send" | "close" | "onopen" | "onmessage" | "onclose">;
  onStatus(status: EngineStatus): void;
  isMissing(error: unknown): boolean;
}

const HISTORY = 300;
const MAX_WAIT = 15_000;
/** A connection that takes longer than this to open won't. Phones that just woke up do that. */
const OPEN_TIMEOUT = 10_000;
/** A connection that lasted this long was a good one, so start the waits over. */
const STEADY = 5_000;

export const backoff = (attempt: number) => Math.min(MAX_WAIT, 500 * 2 ** attempt);

export class Live {
  private view: LiveView = { state: null, link: "connecting", error: null };
  private listeners = new Set<() => void>();
  private socket: ReturnType<LiveDeps["openSocket"]> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private stale = true;
  /** Changes on every start and stop, so work from an earlier run is ignored. */
  private run = 0;

  constructor(readonly companyId: string | null, private deps: LiveDeps) {}

  getView = () => this.view;
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  start() {
    this.stop();
    void this.connect();
  }

  stop() {
    this.run++;
    if (this.timer) clearTimeout(this.timer);
    this.timer = null;
    const socket = this.socket;
    this.socket = null;
    socket?.close();
  }

  /** Try again now instead of waiting. Does nothing while connected or connecting. */
  retryNow = () => {
    if (this.timer) this.start();
  };

  /** Connect anew even if the connection looks fine: after sleeping, a phone can hold a dead one for minutes. */
  wake = () => {
    this.attempt = 0;
    this.start();
  };

  /** Show what the server sent back without waiting for its event. */
  put = (body: EventBody) => {
    if (body.type === "engine.status") this.deps.onStatus(body.status);
    else if (this.view.state) this.set({ state: applyReply(this.view.state, body) });
  };

  private set(change: Partial<LiveView>) {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  private async connect() {
    const run = this.run;
    if (this.companyId !== null && this.stale) {
      try {
        const snapshot = await this.deps.fetchSnapshot(this.companyId);
        if (run !== this.run) return;
        this.stale = false;
        this.set({ state: fromSnapshot(snapshot), error: null });
        void this.loadHistory(this.companyId, snapshot.lastSeq, run);
      } catch (error) {
        if (run !== this.run) return;
        const missing = this.deps.isMissing(error);
        this.set({ error: { text: error instanceof Error ? error.message : String(error), missing } });
        if (!missing) this.waitAndRetry();
        return;
      }
    }

    const socket = (this.socket = this.deps.openSocket());
    let openedAt: number | null = null;
    setTimeout(() => {
      if (socket !== this.socket || openedAt !== null) return;
      this.socket = null;
      socket.close();
      this.waitAndRetry();
    }, OPEN_TIMEOUT);
    socket.onopen = () => {
      if (socket !== this.socket) return;
      openedAt = Date.now();
      if (this.companyId !== null && this.view.state) {
        const hello: ClientMessage = { type: "subscribe", companyId: this.companyId, after: this.view.state.lastSeq };
        socket.send(JSON.stringify(hello));
      }
      this.set({ link: "live" });
      // Status changes are not stored, so one may have been missed.
      this.deps.fetchStatus().then((status) => run === this.run && this.deps.onStatus(status), () => {});
    };
    socket.onmessage = ({ data }) => {
      if (socket !== this.socket) return;
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.type === "error") {
        // The server couldn't continue from where we were. Start from a fresh snapshot.
        this.stale = true;
        this.socket = null;
        socket.close();
        this.waitAndRetry();
      } else if (message.type !== "event") {
        // The basement's measurements are for the basement's own page.
      } else if (message.event.body.type === "engine.status") {
        this.deps.onStatus(message.event.body.status);
      } else if (this.view.state && message.event.companyId === this.companyId) {
        const state = applyEvent(this.view.state, message.event);
        if (state !== this.view.state) this.set({ state });
      }
    };
    socket.onclose = () => {
      if (socket !== this.socket) return;
      this.socket = null;
      if (openedAt !== null && Date.now() - openedAt >= STEADY) this.attempt = 0;
      this.waitAndRetry();
    };
  }

  private waitAndRetry() {
    this.set({ link: "lost" });
    this.timer = setTimeout(() => {
      this.timer = null;
      void this.connect();
    }, backoff(this.attempt++));
  }

  /** Older activity is nice to have, so a failure here is not shown as an error. */
  private async loadHistory(companyId: string, lastSeq: number, run: number) {
    const events = await this.deps.fetchHistory(companyId, Math.max(0, lastSeq - HISTORY), HISTORY).catch(() => []);
    if (run !== this.run || !this.view.state) return;
    const older = feedFromHistory(events.filter((event) => event.seq <= lastSeq));
    this.set({ state: { ...this.view.state, feed: [...this.view.state.feed, ...older] } });
  }
}
