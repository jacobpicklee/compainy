// What the browser knows about the basement, and how events and measurements change it. Pure,
// like state.ts for a company. The state is the server's snapshot, kept up to date.
import type {
  BasementEventBody, BasementLive, BasementSnapshot, MetricsHistory, Metrics, SeriesId, Tech, WorkOrder,
} from "../../shared/basement.ts";
import { BASEMENT } from "../../shared/basement.ts";
import type { CompanyEvent } from "../../shared/types.ts";

export type BasementState = BasementSnapshot;
/** What `basement.changed` can name. */
export type Part = Extract<BasementEventBody, { type: "basement.changed" }>["parts"][number];

/** How many of each stay on the page. Older rows of the logbook come when they're asked for. */
const KEEP = { happenings: 300, audit: 200, chat: 200, answered: 20, notices: 50, refusals: 20 };
const HOUR = 3_600_000;

/** Puts it in the place of the one with the same id, or at the end. */
function upsert<T extends { id: string }>(items: T[], item: T): T[] {
  const at = items.findIndex(({ id }) => id === item.id);
  return at < 0 ? [...items, item] : items.with(at, item);
}
const without = <T extends { id: string }>(items: T[], id: string) => items.filter((item) => item.id !== id);

/** Only ones that are answered are ever dropped. */
function trimOrders(orders: WorkOrder[]): WorkOrder[] {
  const answered = orders.filter(({ state }) => state !== "pending").sort((a, b) => b.at - a.at).slice(KEEP.answered);
  return answered.length ? orders.filter((order) => !answered.includes(order)) : orders;
}

/** One change. Also for what the server sends back to a request, whose event may already have come, or a later one. */
export function change(state: BasementState, body: BasementEventBody): BasementState {
  switch (body.type) {
    case "basement.order": {
      const old = state.orders.find(({ id }) => id === body.order.id);
      return old && old.rev > body.order.rev ? state : { ...state, orders: trimOrders(upsert(state.orders, body.order)) };
    }
    case "basement.said":
      return { ...state, chat: upsert(state.chat, body.said).slice(-KEEP.chat) };
    case "basement.newConversation":
      return { ...state, chat: [] };
    case "basement.happening":
      return { ...state, happenings: upsert(state.happenings, body.happening).slice(-KEEP.happenings) };
    case "basement.audit":
      return { ...state, audit: mergeAudit(state.audit, [body.row]).slice(0, KEEP.audit) };
    case "basement.mode":
      return { ...state, mode: body.mode, paused: body.paused };
    case "basement.tech":
      return { ...state, tech: body.tech };
    case "basement.rule":
      return { ...state, rules: upsert(state.rules, body.rule) };
    case "basement.ruleRemoved":
      return { ...state, rules: without(state.rules, body.ruleId) };
    case "basement.note":
      return { ...state, notebook: upsert(state.notebook, body.entry) };
    case "basement.noteRemoved":
      return { ...state, notebook: without(state.notebook, body.entryId) };
    case "basement.cage":
      return { ...state, cage: body.cage };
    case "basement.notice":
      return { ...state, notices: upsert(state.notices, body.notice).slice(-KEEP.notices) };
    case "basement.refusal":
      return { ...state, refusals: upsert(state.refusals, body.refusal).slice(-KEEP.refusals) };
    case "basement.settings":
      return { ...state, settings: body.settings };
    default:
      // `basement.changed` says only what to fetch again. A newer server may send something nobody here knows.
      return state;
  }
}

/** Applies a stored event once. Repeats and events from the past change nothing. */
export function applyEvent(state: BasementState, event: CompanyEvent): BasementState {
  if (event.companyId !== BASEMENT || event.seq <= state.seq) return state;
  return { ...change(state, event.body as BasementEventBody), seq: event.seq };
}

/** Puts what was measured again into the state, and leaves the rest, which may have moved on since. */
export function refresh(state: BasementState, snapshot: BasementSnapshot, parts: Iterable<Part>): BasementState {
  const next = { ...state };
  const take = <K extends Part>(part: K) => void (next[part] = snapshot[part]);
  for (const part of parts) {
    // The cage has events of its own, so what we have may be newer.
    if (part === "cage" && snapshot.seq < state.seq) continue;
    take(part);
  }
  return next;
}

/** The newest first, each once, and a row that comes again (it was undone) in place of the old one. */
export function mergeAudit(old: BasementState["audit"], more: BasementState["audit"]) {
  const rows = new Map([...old, ...more].map((row) => [row.id, row]));
  return [...rows.values()].sort((a, b) => b.at - a.at);
}

// ---- Measurements ----------------------------------------------------------

const HEAT = ["nominal", "fair", "serious", "critical"] as const;

/** What a series has for these measurements, or null where it can't be measured. Heat counts from 0 (cool) to 3. */
export function measured(series: SeriesId, unit: MetricsHistory["unit"], m: Metrics): number | null {
  switch (series) {
    case "cpu": return m.cpu;
    case "memory": return unit === "share" ? m.memory.used / m.memory.total : m.memory.used;
    case "swap": return m.swap.used;
    case "disk": return unit === "share" ? m.disk.free / m.disk.total : m.disk.free;
    case "network": return m.network.down + m.network.up;
    case "gpu": return m.gpu;
    case "thermal": return HEAT.indexOf(m.thermal);
    case "self": return m.self;
  }
}

/** The newest measurements. The last hour gets a point as soon as one is due, so the little charts go on. */
export function applyLive(state: BasementState, { metrics, headline, health, processes }: BasementLive): BasementState {
  const series = state.series.map((one) => {
    const last = one.points.at(-1);
    if (last && metrics.at - last.at < one.step) return one;
    const value = measured(one.series, one.unit, metrics);
    if (value === null) return one;
    return { ...one, points: [...one.points.filter(({ at }) => at > metrics.at - HOUR), { at: metrics.at, value }] };
  });
  return { ...state, metrics, headline, health, series, processes: processes ?? state.processes };
}

// ---- What the room asks ----------------------------------------------------

/** Work orders that wait for the owner, the oldest first. */
export const pendingOrders = ({ orders }: Pick<BasementState, "orders">) => orders.filter(({ state }) => state === "pending").sort((a, b) => a.at - b.at);

/** The tech as the room shows him. With nothing else to do, he brings what waits for the owner to the help desk. */
export function techOf(state: Pick<BasementState, "orders" | "tech" | "paused">): Tech {
  const { tech, paused } = state;
  if (paused) return { ...tech, state: "idle", doing: "Paused by you" };
  const waits = pendingOrders(state).length > 0;
  if (tech.state === "idle" && waits) return { ...tech, state: "waiting", doing: "Waiting for you at the help desk" };
  // He may still say so for a moment after the last one was answered.
  if (tech.state === "waiting" && !waits) return { ...tech, state: "idle", doing: "Watching the racks" };
  return tech;
}
