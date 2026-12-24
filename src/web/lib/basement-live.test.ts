import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { BasementSnapshot } from "../../shared/basement.ts";
import type { ServerMessage } from "../../shared/types.ts";
import { basementEvent, basementSnapshot, NOW } from "./basement-fixtures.ts";
import { BasementConnection } from "./basement-live.ts";
import { backoff } from "./connection.ts";

class FakeSocket {
  sent: unknown[] = [];
  onopen: WebSocket["onopen"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onclose: WebSocket["onclose"] = null;
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() {}
  open() { (this.onopen as unknown as () => void)(); }
  drop() { (this.onclose as unknown as () => void)(); }
  receive(message: ServerMessage) { (this.onmessage as unknown as (e: unknown) => void)({ data: JSON.stringify(message) }); }
}
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

let sockets: FakeSocket[];
/** What the server says next. An error is a request that fails. */
let answers: (BasementSnapshot | Error)[];
let looks: number;
const make = () =>
  new BasementConnection({
    fetchSnapshot: async () => {
      looks++;
      const answer = answers.length > 1 ? answers.shift()! : answers[0]!;
      if (answer instanceof Error) throw answer;
      return answer;
    },
    openSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    isMissing: () => false,
  });
async function opened() {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.open();
  return live;
}
const changed = (seq: number, ...parts: ("volumes" | "locks")[]): ServerMessage => ({ type: "event", event: basementEvent(seq, { type: "basement.changed", parts }) });
const measured = (cpu: number): ServerMessage => ({ type: "basement.live", live: { metrics: { ...basementSnapshot().metrics, at: NOW, cpu }, headline: "Busy", health: "warn" } });

beforeEach(() => {
  jest.useFakeTimers();
  [sockets, answers, looks] = [[], [basementSnapshot()], 0];
});
afterEach(() => void jest.useRealTimers());

test("subscribes to the basement after its snapshot, and takes measurements and events", async () => {
  const live = await opened();
  expect(sockets[0]!.sent).toEqual([{ type: "subscribe", companyId: "basement", after: 10 }]);
  sockets[0]!.receive(measured(0.9));
  sockets[0]!.receive({ type: "event", event: basementEvent(11, { type: "basement.mode", mode: "observe", paused: true }) });
  expect(live.getView()).toMatchObject({ link: "live", state: { headline: "Busy", metrics: { cpu: 0.9 }, paused: true, seq: 11 } });
});

test("looks again at what changed, once for everything that comes during a look", async () => {
  const live = await opened();
  answers = [basementSnapshot({ volumes: [], paused: true, seq: 11 }), basementSnapshot({ locks: [], volumes: [], seq: 13 })];
  sockets[0]!.receive(changed(11, "volumes"));
  sockets[0]!.receive(changed(12, "locks"));
  sockets[0]!.receive(changed(13, "volumes"));
  await settle();
  expect(looks).toBe(3);
  // Only the parts that were named: the rest has events of its own.
  expect(live.getView().state).toMatchObject({ volumes: [], locks: [], paused: false, seq: 13 });
});

test("a look that failed is made up for when the server is heard from again", async () => {
  const live = await opened();
  answers = [new Error("asleep"), basementSnapshot({ volumes: [] })];
  sockets[0]!.receive(changed(11, "volumes"));
  await settle();
  expect(live.getView().state!.volumes).not.toEqual([]);
  sockets[0]!.receive(measured(0.1));
  await settle();
  expect(live.getView().state!.volumes).toEqual([]);
});

test("after a lost connection it keeps what it has and goes on after the last event", async () => {
  const live = await opened();
  sockets[0]!.receive({ type: "event", event: basementEvent(11, { type: "basement.mode", mode: "observe", paused: true }) });
  sockets[0]!.drop();
  expect(live.getView()).toMatchObject({ link: "lost", state: { paused: true } });
  jest.advanceTimersByTime(backoff(0));
  await settle();
  sockets[1]!.open();
  expect(sockets[1]!.sent).toEqual([{ type: "subscribe", companyId: "basement", after: 11 }]);
});

test("shows an answer right away, and its event changes nothing", async () => {
  const live = await opened();
  live.put({ type: "basement.said", said: { id: "s", at: NOW, from: "you", text: "Hi", via: "basement" } });
  sockets[0]!.receive({ type: "event", event: basementEvent(11, { type: "basement.said", said: { id: "s", at: NOW, from: "you", text: "Hi", via: "basement" } }) });
  expect(live.getView().state!.chat).toHaveLength(1);
});
