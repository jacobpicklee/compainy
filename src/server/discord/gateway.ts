// The live connection that Discord tells us things through. Kept small on purpose: after
// any interruption it just connects again, and whoever listens asks for what was missed.
// Nothing here may throw, because agents are at work in the same process.
import { GatewayCloseCodes, GatewayDispatchEvents, GatewayIntentBits, GatewayOpcodes } from "discord-api-types/v10";
import type { GatewayReceivePayload } from "discord-api-types/v10";
import { messageOf } from "../errors.ts";

const INTENTS = GatewayIntentBits.Guilds | GatewayIntentBits.GuildMessages | GatewayIntentBits.MessageContent;
const FIRST_WAIT_MS = 2000;
const LONGEST_WAIT_MS = 5 * 60_000;
/** Time to say hello and let us in. */
const PATIENCE_MS = 30_000;

/** A connection that lasted this long was a good one. */
const STEADY_MS = 60_000;

/** Trying again wouldn't help with these. */
const FATAL: Partial<Record<number, string>> = {
  [GatewayCloseCodes.AuthenticationFailed]: "Discord doesn't take the bot's token any more. Make a new one and run `bun run discord`.",
  [GatewayCloseCodes.InvalidIntents]: "Discord refused what the bot asked to hear.",
  [GatewayCloseCodes.DisallowedIntents]: "The bot may not read messages. Switch on \"Message Content Intent\" under Bot at https://discord.com/developers/applications.",
};

export interface GatewayOptions {
  token: string;
  url?: string;
  /** Connected, for the first time or again. Anything may have happened since the last time. */
  onReady(): void;
  /** The connection that was ready is gone. */
  onLost?(): void;
  onEvent(type: string, data: unknown): void;
  /** For the tests. */
  firstWaitMs?: number;
}

/** Stays connected until the returned function is called. */
export function connect({ token, url = "wss://gateway.discord.gg/?v=10&encoding=json", onReady, onLost, onEvent, firstWaitMs = FIRST_WAIT_MS }: GatewayOptions): () => void {
  let socket: WebSocket | null = null;
  let stopped = false;
  let wait = firstWaitMs;
  let retry: ReturnType<typeof setTimeout> | undefined;

  const open = () => {
    let seq: number | null = null;
    let beats: ReturnType<typeof setInterval> | undefined;
    let first: ReturnType<typeof setTimeout> | undefined;
    let heard = true;
    let over = false;
    let readyAt = 0;

    /** Ends this connection once, however it broke, and plans the next one. */
    const end = (code: number | null, why: string) => {
      if (over) return;
      over = true;
      clearInterval(beats);
      clearTimeout(first);
      clearTimeout(patience);
      try {
        current?.close();
      } catch {
        // It was closed already.
      }
      if (stopped) return;
      if (readyAt) onLost?.();
      // A connection that keeps breaking right away shouldn't be asked for all the time.
      if (readyAt && Date.now() - readyAt > STEADY_MS) wait = firstWaitMs;
      const fatal = code === null ? undefined : FATAL[code];
      if (fatal) return console.error(`Discord: ${fatal}`);
      console.warn(`Discord: connection lost (${why}). Trying again in ${Math.round(wait / 1000)} s.`);
      retry = setTimeout(open, wait);
      wait = Math.min(wait * 2, LONGEST_WAIT_MS);
    };
    const patience = setTimeout(() => end(null, "no answer"), PATIENCE_MS);
    const send = (op: GatewayOpcodes, d: unknown) => {
      try {
        current?.send(JSON.stringify({ op, d }));
      } catch (error) {
        end(null, messageOf(error));
      }
    };
    const beat = () => {
      // Nothing came back since the last one, so the line is dead, however open it looks.
      if (!heard) return end(null, "no heartbeat");
      heard = false;
      send(GatewayOpcodes.Heartbeat, seq);
    };

    let current: WebSocket | null = null;
    try {
      current = socket = new WebSocket(url);
    } catch (error) {
      return end(null, messageOf(error));
    }
    current.onerror = () => end(null, "network error");
    current.onclose = ({ code }) => end(code, `code ${code}`);
    current.onmessage = ({ data }) => {
      if (over) return;
      try {
        const payload = JSON.parse(String(data)) as GatewayReceivePayload;
        if (payload.s !== null && payload.s !== undefined) seq = payload.s;
        switch (payload.op) {
          case GatewayOpcodes.Hello: {
            const every = payload.d.heartbeat_interval;
            first = setTimeout(() => {
              beat();
              beats = setInterval(beat, every);
            }, every * Math.random());
            send(GatewayOpcodes.Identify, { token, intents: INTENTS, properties: { os: "macOS", browser: "compAIny", device: "compAIny" } });
            return;
          }
          case GatewayOpcodes.Heartbeat:
            return send(GatewayOpcodes.Heartbeat, seq);
          case GatewayOpcodes.HeartbeatAck:
            heard = true;
            return;
          case GatewayOpcodes.Reconnect:
          case GatewayOpcodes.InvalidSession:
            return end(null, "Discord asked for a new one");
          case GatewayOpcodes.Dispatch:
            if (payload.t === GatewayDispatchEvents.Ready) {
              clearTimeout(patience);
              readyAt = Date.now();
              onReady();
            } else onEvent(payload.t, payload.d);
        }
      } catch (error) {
        console.error("Discord: couldn't handle an event:", error);
      }
    };
  };
  open();

  return () => {
    stopped = true;
    clearTimeout(retry);
    try {
      socket?.close(1000);
    } catch {
      // It was closed already.
    }
  };
}
