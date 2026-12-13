import { afterEach, beforeEach, expect, jest, test } from "bun:test";
import type { CompanyEvent, EngineStatus, ServerMessage } from "../../shared/types.ts";
import { card, event, snapshot } from "./fixtures.ts";
import { backoff, Live, type LiveDeps } from "./live.ts";

class FakeSocket {
  sent: unknown[] = [];
  closed = false;
  onopen: WebSocket["onopen"] = null;
  onmessage: WebSocket["onmessage"] = null;
  onclose: WebSocket["onclose"] = null;
  send(text: string) { this.sent.push(JSON.parse(text)); }
  close() { this.closed = true; }
  open() { (this.onopen as unknown as () => void)(); }
  drop() { (this.onclose as unknown as () => void)(); }
  receive(message: ServerMessage) { (this.onmessage as unknown as (e: unknown) => void)({ data: JSON.stringify(message) }); }
  event(event: CompanyEvent) { this.receive({ type: "event", event }); }
}

const settle = async () => { for (let i = 0; i < 10; i++) await Promise.resolve(); };
const renamed = (seq: number, title: string) => event(seq, { type: "card.updated", card: card({ title }) });
const status = (runningTurns: number): EngineStatus => ({
  fake: true, runningTurns, queuedJobs: 0, settings: { maxConcurrentTurns: 2, usagePauseAt: 0.8, turnMemoryGb: null }, usagePause: null, planUsage: {},
});

let sockets: FakeSocket[];
let statuses: EngineStatus[];
let snapshots: number;

function make(companyId: string | null = "co", deps: Partial<LiveDeps> = {}) {
  return new Live(companyId, {
    fetchSnapshot: async () => { snapshots++; return snapshot(); },
    fetchHistory: async () => [],
    fetchStatus: async () => status(0),
    openSocket: () => { const socket = new FakeSocket(); sockets.push(socket); return socket; },
    onStatus: (s) => statuses.push(s),
    isMissing: () => false,
    ...deps,
  });
}

beforeEach(() => {
  jest.useFakeTimers();
  [sockets, statuses, snapshots] = [[], [], 0];
});
afterEach(() => void jest.useRealTimers());

test("loads the snapshot, then subscribes from its lastSeq and applies events", async () => {
  const live = make();
  live.start();
  await settle();
  expect(live.getView()).toMatchObject({ link: "connecting", state: { lastSeq: 10 } });
  sockets[0]!.open();
  expect(sockets[0]!.sent).toEqual([{ type: "subscribe", companyId: "co", after: 10 }]);
  sockets[0]!.event(renamed(11, "New"));
  expect(live.getView()).toMatchObject({ link: "live", state: { lastSeq: 11, cards: { c1: { title: "New" } } } });
});

test("after a lost connection it keeps what it has and catches up from the last event", async () => {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.open();
  sockets[0]!.event(renamed(11, "Before"));
  sockets[0]!.drop();
  expect(live.getView()).toMatchObject({ link: "lost", state: { cards: { c1: { title: "Before" } } } });

  jest.advanceTimersByTime(backoff(0));
  await settle();
  sockets[1]!.open();
  expect(sockets[1]!.sent).toEqual([{ type: "subscribe", companyId: "co", after: 11 }]);
  sockets[1]!.event(renamed(11, "Repeated"));
  sockets[1]!.event(renamed(12, "Missed"));
  expect(live.getView()).toMatchObject({ link: "live", state: { lastSeq: 12, cards: { c1: { title: "Missed" } } } });
  expect(snapshots).toBe(1);
});

test("waits longer after each failure, up to a limit, and starts over after a steady connection", async () => {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.drop();
  jest.advanceTimersByTime(backoff(0));
  await settle();
  sockets[1]!.drop();
  jest.advanceTimersByTime(backoff(1) - 1);
  await settle();
  expect(sockets).toHaveLength(2);
  jest.advanceTimersByTime(1);
  await settle();
  expect(sockets).toHaveLength(3);
  expect(backoff(50)).toBe(15_000);

  sockets[2]!.open();
  jest.advanceTimersByTime(6_000);
  sockets[2]!.drop();
  jest.advanceTimersByTime(backoff(0));
  await settle();
  expect(sockets).toHaveLength(4);
});

test("retryNow skips the wait, and does nothing while connected", async () => {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.open();
  live.retryNow();
  expect(sockets).toHaveLength(1);
  sockets[0]!.drop();
  live.retryNow();
  await settle();
  expect(sockets).toHaveLength(2);
  sockets[1]!.open();
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(sockets).toHaveLength(2);
});

test("loads a fresh snapshot when the server can't continue from the last event", async () => {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.open();
  sockets[0]!.receive({ type: "error", error: "Unknown sequence" });
  expect(sockets[0]!.closed).toBe(true);
  jest.advanceTimersByTime(backoff(0));
  await settle();
  expect(snapshots).toBe(2);
  expect(sockets).toHaveLength(2);
});

test("keeps trying when the company can't be loaded, but not when it doesn't exist", async () => {
  let missing = false;
  let tries = 0;
  const deps = { fetchSnapshot: async () => { tries++; throw new Error("No luck"); }, isMissing: () => missing };
  const live = make("co", deps);
  live.start();
  await settle();
  expect(live.getView().error).toEqual({ text: "No luck", missing: false });
  jest.advanceTimersByTime(backoff(0));
  await settle();
  expect(tries).toBe(2);

  missing = true;
  jest.advanceTimersByTime(backoff(1));
  await settle();
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(tries).toBe(3);
});

test("adds older activity below what already came in live", async () => {
  let finish = (_: CompanyEvent[]) => {};
  const live = make("co", { fetchHistory: () => new Promise((done) => void (finish = done)) });
  live.start();
  await settle();
  sockets[0]!.open();
  sockets[0]!.event(event(11, { type: "card.updated", card: card({ column: "design" }) }));
  const log = (seq: number, text: string) => event(seq, { type: "log", level: "info", text, agentId: null, cardId: null, taskId: null });
  finish([log(8, "Older"), log(9, "Old"), log(11, "Already seen")]);
  await settle();
  expect(live.getView().state?.feed.map((item) => item.text)).toEqual(["Moved to Design", "Old", "Older"]);
  expect(live.getView().state?.lastSeq).toBe(11);
});

test("without a company it only listens for the engine's status", async () => {
  const live = make(null);
  live.start();
  await settle();
  sockets[0]!.open();
  await settle();
  sockets[0]!.event(event(0, { type: "engine.status", status: status(2) }, { companyId: null }));
  expect(sockets[0]!.sent).toEqual([]);
  expect(statuses.map((s) => s.runningTurns)).toEqual([0, 2]);
});

test("stop closes the socket and ignores anything that comes after", async () => {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.open();
  live.stop();
  sockets[0]!.event(renamed(11, "Late"));
  sockets[0]!.drop();
  jest.advanceTimersByTime(60_000);
  await settle();
  expect(sockets).toHaveLength(1);
  expect(live.getView().state?.lastSeq).toBe(10);
});

test("after sleeping it drops a connection that only looks alive, and catches up", async () => {
  const live = make();
  live.start();
  await settle();
  sockets[0]!.open();
  sockets[0]!.event(renamed(11, "New"));
  live.wake();
  await settle();
  expect(sockets[0]!.closed).toBe(true);
  sockets[1]!.open();
  expect(sockets[1]!.sent).toEqual([{ type: "subscribe", companyId: "co", after: 11 }]);
  expect(live.getView().link).toBe("live");
  expect(snapshots).toBe(1);
});

test("a connection that never opens is tried again", async () => {
  const live = make();
  live.start();
  await settle();
  jest.advanceTimersByTime(10_000);
  expect(sockets[0]!.closed).toBe(true);
  expect(live.getView().link).toBe("lost");
  jest.advanceTimersByTime(backoff(0));
  await settle();
  sockets[1]!.open();
  jest.advanceTimersByTime(20_000);
  expect(live.getView().link).toBe("live");
  expect(sockets).toHaveLength(2);
});
