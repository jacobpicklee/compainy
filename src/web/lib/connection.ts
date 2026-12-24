// Keeps something of the server's up to date: load all of it, then follow its events, and
// after a lost connection, the events that were missed. What it is, the classes that build on
// this know: one company (live.ts) or the basement (basement-live.ts).
import type { ClientMessage, ServerMessage } from "../../shared/types.ts";

export type Link = "connecting" | "live" | "lost";

export interface View<S> {
  state: S | null;
  link: Link;
  /** Why it couldn't be loaded. */
  error: { text: string; missing: boolean } | null;
}

export interface ConnectionDeps {
  openSocket(): Pick<WebSocket, "send" | "close" | "onopen" | "onmessage" | "onclose">;
  isMissing(error: unknown): boolean;
}

const MAX_WAIT = 15_000;
/** A connection that takes longer than this to open won't. Phones that just woke up do that. */
const OPEN_TIMEOUT = 10_000;
/** A connection that lasted this long was a good one, so start the waits over. */
const STEADY = 5_000;

export const backoff = (attempt: number) => Math.min(MAX_WAIT, 500 * 2 ** attempt);

export abstract class Connection<S> {
  private view: View<S> = { state: null, link: "connecting", error: null };
  private listeners = new Set<() => void>();
  private socket: ReturnType<ConnectionDeps["openSocket"]> | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private attempt = 0;
  private stale = true;
  /** Changes on every start and stop, so work from an earlier run is ignored. */
  protected run = 0;

  /** `topic` is what it subscribes to. Without one it loads nothing, and only hears what everybody hears. */
  constructor(private topic: string | null, private link: ConnectionDeps) {}

  protected abstract load(topic: string): Promise<S>;
  /** The last event that the state has in it. */
  protected abstract positionOf(state: S): number;
  protected abstract receive(message: Exclude<ServerMessage, { type: "error" }>): void;
  /** Right after a fresh state is in. */
  protected onLoaded(_state: S) {}
  protected onOpen() {}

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

  protected set(change: Partial<View<S>>) {
    this.view = { ...this.view, ...change };
    for (const listener of this.listeners) listener();
  }

  private async connect() {
    const run = this.run;
    if (this.topic !== null && this.stale) {
      try {
        const state = await this.load(this.topic);
        if (run !== this.run) return;
        this.stale = false;
        this.set({ state, error: null });
        this.onLoaded(state);
      } catch (error) {
        if (run !== this.run) return;
        const missing = this.link.isMissing(error);
        this.set({ error: { text: error instanceof Error ? error.message : String(error), missing } });
        if (!missing) this.waitAndRetry();
        return;
      }
    }

    const socket = (this.socket = this.link.openSocket());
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
      if (this.topic !== null && this.view.state) {
        const hello: ClientMessage = { type: "subscribe", companyId: this.topic, after: this.positionOf(this.view.state) };
        socket.send(JSON.stringify(hello));
      }
      this.set({ link: "live" });
      this.onOpen();
    };
    socket.onmessage = ({ data }) => {
      if (socket !== this.socket) return;
      const message = JSON.parse(String(data)) as ServerMessage;
      if (message.type !== "error") return this.receive(message);
      // The server couldn't continue from where we were. Start from a fresh snapshot.
      this.stale = true;
      this.socket = null;
      socket.close();
      this.waitAndRetry();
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
}
