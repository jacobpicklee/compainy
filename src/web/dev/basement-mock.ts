// The basement of the mock server: every route of shared/basement.ts, on a pretend Mac that
// keeps what the panels change. It plays along, but it checks far less than the real policy does.
import type {
  ActionRequest, ActRequest, AnswerRequest, AuditRow, BasementEventBody, BasementLive, BasementSettings, GuardRequest, Happening, ModeRequest, OrderItem, ProcessDetail, SayRequest, Via, WorkOrder,
} from "../../shared/basement.ts";
import { applyLive, change, type Part } from "../lib/basement.ts";
import { size } from "../lib/text.ts";
import { bare, historyOf, isRange, isSeries, metricsAt, sample } from "./basement-sample.ts";

const MINUTE = 60_000, DAY = 1440 * MINUTE, MIB = 1024 ** 2;
/** What the tech is up to, in turn, so that the room shows each of his moods. */
const MOODS = [
  { state: "idle", doing: "Watching the racks", ms: 20_000 },
  { state: "thinking", doing: "Thinking about the memory", ms: 5000 },
  { state: "acting", doing: "Checking the racks", ms: 7000 },
] as const;

export function mockBasement({ emit, position, floors, refuse, empty }: {
  emit(body: BasementEventBody): void;
  /** The event log's last number. */
  position(): number;
  floors(): { id: string; name: string }[];
  refuse(message: string, status?: number): Error;
  empty: boolean;
}) {
  let state = { ...(empty ? bare(Date.now()) : sample(Date.now(), floors())), seq: 0 };
  let n = 0;
  const id = (kind: string) => `${kind}-new-${++n}`;
  /** Keeps it the way the website does, and tells every browser. */
  const put = (body: BasementEventBody) => {
    state = change(state, body);
    emit(body);
  };
  const changed = (part: Partial<Pick<typeof state, Part>>) => {
    state = { ...state, ...part };
    emit({ type: "basement.changed", parts: Object.keys(part) as Part[] });
  };
  const find = <T extends { id: string }>(items: T[], wanted: string | undefined, what: string): T => {
    const found = items.find((item) => item.id === wanted);
    if (!found) throw refuse(`That ${what} doesn't exist any more.`, 404);
    return found;
  };
  const print = (kind: Happening["kind"], text: string, result: string | null = null, who: Happening["who"] = "you", via: Via = "basement") =>
    put({ type: "basement.happening", happening: { id: id("h"), at: Date.now(), who, via, kind, text, result } });
  const log = (row: Pick<AuditRow, "tool" | "tier" | "what" | "decision" | "result"> & Partial<AuditRow>) =>
    put({ type: "basement.audit", row: { id: id("a"), at: Date.now(), by: "basement", undo: null, undone: false, ...row } });

  // ---- Acting ----

  /** How to take an action of the logbook back. */
  const undos = new Map<string, ActionRequest>([["a3", { action: "app_launch", params: { bundleId: "com.spotify.client" } }], ["a2", { action: "startup_enable", params: { label: "com.adobe.ARMDC.Communicator" } }]]);

  /** What a request is in words, or why it can't be. */
  function describe({ action, params: p }: ActionRequest): Omit<OrderItem, "id" | "action" | "result"> & { undo?: { label: string; request: ActionRequest }; guard?: string; go(): string } {
    const plain = { detail: Object.values(p).flat().join(", "), tier: "T1" as const, frees: null, localOnly: false, admin: false };
    switch (action) {
      case "app_quit": case "app_force_quit": case "process_signal": {
        const process = state.processes.find((one) => ("pid" in p ? one.pid === p.pid && one.startedAt === p.startedAt : one.bundleId === p.bundleId));
        if (!process) throw refuse("That program isn't running any more.", 409);
        const force = action === "app_force_quit" || p.sig === "KILL";
        return {
          ...plain, text: `${force ? "Force quit" : "Quit"} ${process.name}`, tier: force ? "T2" : "T1", frees: process.memory, guard: process.protected?.reason,
          undo: process.bundleId ? { label: `Open ${process.name} again`, request: { action: "app_launch", params: { bundleId: process.bundleId } } } : undefined,
          go: () => {
            state = { ...state, processes: state.processes.filter((one) => one !== process) };
            return `Quit, ${Math.round(process.memory / MIB)} MB freed`;
          },
        };
      }
      case "app_launch":
        return { ...plain, text: `Open ${String(p.bundleId).split(".").at(-1)}`, go: () => "Opened again" };
      case "storage_clean": {
        const kind = find(state.reclaimable, (p.categoryIds as string[])[0], "kind of storage");
        const items = kind.choices.filter((item) => (p.itemIds as string[] | undefined)?.includes(item.id));
        if (kind.pick && items.length === 0) throw refuse("The items have to be named one by one for this kind of storage.");
        const frees = kind.pick ? items.reduce((sum, { bytes }) => sum + bytes, 0) : kind.bytes;
        return {
          ...plain, text: `Clean ${kind.name}${kind.pick ? ` (${items.map(({ path }) => path.split("/").at(-1)).join(", ")})` : ""}`, tier: kind.tier, frees,
          go: () => {
            const left = kind.choices.filter((item) => !items.includes(item));
            const rest = { ...kind, bytes: kind.bytes - frees, items: left.length, choices: left };
            const free = state.metrics.disk.free + frees;
            state = { ...state, metrics: { ...state.metrics, disk: { ...state.metrics.disk, free } } };
            changed({ reclaimable: kind.pick && left.length ? state.reclaimable.map((one) => (one.id === kind.id ? rest : one)) : state.reclaimable.filter((one) => one.id !== kind.id) });
            return `${size(frees)} freed, measured`;
          },
        };
      }
      case "startup_disable": case "startup_enable": case "daemon_remove": {
        const item = find(state.startup, p.label as string, "startup item");
        const on = action === "startup_enable", caged = action === "daemon_remove";
        return {
          ...plain, text: caged ? `Put ${item.name} in the cage` : `Turn ${on ? "on" : "off"} ${item.name}`, tier: "T2", localOnly: true, admin: caged, guard: item.protected?.reason,
          undo: caged ? undefined : { label: `Turn it ${on ? "off" : "on"} again`, request: { action: on ? "startup_disable" : "startup_enable", params: { label: item.id } } },
          go: () => {
            changed({ startup: caged ? state.startup.filter((one) => one !== item) : state.startup.map((one) => (one.id === item.id ? { ...one, on, disabledHere: !on } : one)) });
            if (caged) put({ type: "basement.cage", cage: [...state.cage, { id: crypto.randomUUID(), name: item.name, from: item.program ?? item.name, at: Date.now(), bytes: 6e6, root: true }] });
            return caged ? "In the cage" : on ? "Starts with the Mac again" : "Won't start with the Mac";
          },
        };
      }
      case "quarantine_restore": {
        const item = find(state.cage, p.quarantineId as string, "thing in the cage");
        return { ...plain, text: `Put back ${item.name}`, tier: "T2", localOnly: true, admin: true, go: () => { put({ type: "basement.cage", cage: state.cage.filter((one) => one.id !== item.id) }); return "Back where it was"; } };
      }
      default:
        throw refuse("The pretend basement can't do that.");
    }
  }

  const requests = new Map<string, ActionRequest[]>([
    ["order-1", ["com.valvesoftware.steam", "com.spotify.client", "com.hnc.Discord"].map((bundleId) => ({ action: "app_quit", params: { bundleId } }))],
    ["order-2", [{ action: "daemon_remove", params: { label: "com.nordvpn.macos.helper" } }]],
  ]);

  function save(order: WorkOrder): WorkOrder {
    put({ type: "basement.order", order });
    return order;
  }

  /** Does the items that were approved, at once. */
  function carryOut(order: WorkOrder, only?: string[]): WorkOrder {
    const all = requests.get(order.id)!;
    let failed = false;
    const items = order.items.map((item, i): OrderItem => {
      if (only && !only.includes(item.id)) return { ...item, result: "Left out" };
      try {
        const what = describe(all[i]!);
        const result = what.go();
        const row = id("a");
        if (what.undo) undos.set(row, what.undo.request);
        log({ id: row, tool: item.action, tier: item.tier, what: item.text, decision: "approved", result, undo: what.undo ? { label: what.undo.label, until: Date.now() + DAY } : null });
        print("done", item.text, result);
        return { ...item, result };
      } catch (problem) {
        failed = true;
        return { ...item, result: (problem as Error).message };
      }
    });
    return save({ ...order, items, state: failed ? "failed" : "done", answeredBy: "basement", rev: order.rev + 1 });
  }

  function ask(all: ActionRequest[], override = false): WorkOrder {
    const found = all.map(describe);
    const guarded = found.find(({ guard }) => guard);
    if (guarded && !override) {
      put({ type: "basement.refusal", refusal: { id: id("r"), at: Date.now(), what: guarded.text, why: guarded.guard!, request: all[found.indexOf(guarded)] } });
      throw refuse(`That's protected: ${guarded.guard}.`, 409);
    }
    const some = (key: "admin" | "localOnly") => found.some((one) => one[key]);
    const order: WorkOrder = {
      id: id("order"), title: found.length === 1 ? found[0]!.text : `${found[0]!.text} and ${found.length - 1} more`, why: "You asked for it, down here.", tier: found.some(({ tier }) => tier === "T2") ? "T2" : "T1", state: "pending",
      items: found.map(({ text, detail, tier, frees, localOnly, admin }, i) => ({ id: `i${i}`, action: all[i]!.action, text, detail, tier, frees, localOnly, admin, result: null })),
      localOnly: some("localOnly"), admin: some("admin"), undo: found.some(({ undo }) => undo) ? "From the logbook, for a day" : "It can't be undone", proposedBy: "basement", at: Date.now(), expiresAt: Date.now() + 30 * MINUTE, answeredBy: null, rev: 1,
    };
    requests.set(order.id, all);
    return order.admin ? save(order) : carryOut(order);
  }

  function pending(orderId: string | undefined, rev: number) {
    const order = find(state.orders, orderId, "work order");
    if (order.state !== "pending") throw refuse("That work order was answered already.", 409);
    if (order.rev !== rev) throw refuse("The work order changed while you read it. Look at it again.", 409);
    return order;
  }

  // ---- The tech ----

  let turn: { timers: Timer[] } | null = null;
  const mood = (doing: string, now: "idle" | "thinking" | "acting") => put({ type: "basement.tech", tech: { ...state.tech, state: now, doing } });
  function stop() {
    turn?.timers.forEach(clearTimeout);
    turn = null;
    mood("Watching the racks", "idle");
  }
  function answer(text: string): string {
    const said = text.toLowerCase();
    if (/slow|lag|fan|hot/.test(said)) return "Nothing's struggling right now: the CPU is low, memory pressure is normal and it's cool down here. If it felt slow a minute ago, it was probably a build, which took 2.6 GB for a while. I can't stop that one: it's one of compAIny's own.";
    if (/disk|space|full|storage/.test(said)) return `You have ${size(state.metrics.disk.free)} free. The biggest things you could let go of are in the junk corner. I won't touch those without you picking them.`;
    if (/memory|ram|swap/.test(said)) return "About 11 of 16 GB is in use and pressure is normal. Steam, Spotify and Discord have been idle for hours; I put a work order for them on the help desk.";
    return "Got it. I looked at the racks, the tank and the shelves, and nothing needs you right now. If something should change, I'll write a work order and bring it to the help desk.";
  }
  function reply(text: string) {
    if (state.paused) return;
    turn?.timers.forEach(clearTimeout);
    mood("Thinking about what you asked", "thinking");
    turn = {
      timers: [
        setTimeout(() => { mood("Looking at the racks", "acting"); print("tool", "system_overview", state.headline, "tech", "tech"); }, 1500),
        setTimeout(() => {
          turn = null;
          put({ type: "basement.said", said: { id: id("c"), at: Date.now(), from: "tech", text: answer(text), via: null } });
          mood("Watching the racks", "idle");
        }, 3500),
      ],
    };
  }
  // He goes about his day, and what nobody answers expires.
  let next = 0, until = Date.now() + MOODS[0].ms;
  setInterval(() => {
    for (const order of state.orders) if (order.state === "pending" && order.expiresAt < Date.now()) save({ ...order, state: "expired", rev: order.rev + 1 });
    if (turn || state.paused || Date.now() < until) return;
    next = (next + 1) % MOODS.length;
    until = Date.now() + MOODS[next]!.ms;
    mood(MOODS[next]!.doing, MOODS[next]!.state);
  }, 1000).unref();

  // ---- Measuring ----

  let looks = 0;
  /** For the sockets that watch. */
  function live(): BasementLive {
    const metrics = metricsAt(Date.now(), state.metrics.disk.free);
    const wobble = (value: number) => value * (0.94 + Math.random() * 0.12);
    const processes = looks++ % 3 === 0 ? state.processes.map((one) => ({ ...one, cpu: wobble(one.cpu), memory: wobble(one.memory) })) : undefined;
    const news: BasementLive = { metrics, headline: `All normal · ${size(metrics.disk.free)} free · pressure normal`, health: "good", processes };
    // Kept without the wobble, or it would add up.
    state = applyLive(state, { ...news, processes: undefined });
    return news;
  }

  async function api(request: Request, url: URL): Promise<unknown> {
    const [what, one, more] = url.pathname.split("/").slice(3);
    const body = async <T>() => (await request.json()) as T;
    switch (`${request.method} ${what ?? ""}${more ? `/${more}` : ""}`) {
      case "GET ":
        return { ...state, seq: position() };
      case "GET history": {
        const series = url.searchParams.get("series"), range = url.searchParams.get("range");
        if (!isSeries(series) || !isRange(range)) throw refuse("There's no history of that.");
        return historyOf(series, range, Date.now(), state.metrics.disk.free);
      }
      case "GET processes": {
        const process = state.processes.find(({ pid }) => pid === Number(one));
        if (!process) throw refuse("That program isn't running any more.", 404);
        return { ...process, cwd: process.kind === "process" ? "~" : null, signedBy: process.kind === "app" ? "a known developer" : null, ports: state.ports.filter(({ pid }) => pid === process.pid) } satisfies ProcessDetail;
      }
      case "GET audit": {
        const before = Number(url.searchParams.get("before") ?? Infinity), words = url.searchParams.get("q")?.toLowerCase() ?? "";
        const old = Array.from({ length: empty ? 0 : 60 }, (_, i): AuditRow => ({ id: `old-${i}`, at: sinceStart - (3 + i / 3) * DAY, tool: i % 4 ? "system_overview" : "storage_clean", tier: i % 4 ? "T0" : "T1", what: i % 4 ? "Looked at the racks" : "Clean Homebrew's cache", decision: i % 4 ? "read" : "allowed", by: i % 4 ? "tech" : "rule", result: i % 4 ? "All normal" : "1.1 GB freed", undo: null, undone: false }));
        return [...state.audit, ...old].filter((row) => row.at < before && `${row.tool} ${row.what} ${row.by} ${row.result}`.toLowerCase().includes(words)).slice(0, 25);
      }
      case "POST messages": {
        const { text } = await body<SayRequest>();
        const said = { id: id("c"), at: Date.now(), from: "you", text, via: "basement" } as const;
        put({ type: "basement.said", said });
        print("said", text);
        reply(text);
        return said;
      }
      case "POST conversation": {
        stop();
        put({ type: "basement.newConversation" });
        return null;
      }
      case "POST stop":
        stop();
        print("done", "Hung up on the tech", "He stopped");
        return null;
      case "POST mode": {
        const { mode = state.mode, paused = state.paused } = await body<ModeRequest>();
        if (paused && !state.paused) stop();
        put({ type: "basement.mode", mode, paused });
        print("done", paused ? "Pressed the emergency stop" : `The dial is on ${mode}`);
        return null;
      }
      case "POST actions": {
        const { items, override } = await body<ActRequest>();
        return ask(items, override);
      }
      case "POST orders": {
        const { answer, items, always, rev } = await body<AnswerRequest>();
        const order = pending(one, rev);
        if (answer === "deny") {
          print("refused", `Denied: ${order.title}`, "Nothing was done");
          log({ tool: order.items[0]!.action, tier: order.tier, what: order.title, decision: "denied", result: "Nothing was done" });
          return save({ ...order, state: "denied", answeredBy: "basement", rev: rev + 1 });
        }
        if (order.admin) throw refuse("This one needs your admin password.", 403);
        if (always) put({ type: "basement.rule", rule: { id: id("rule"), text: `Always: ${order.title}`, action: order.items[0]!.action, scope: "exactly this, from a work order", until: null, on: true, proposed: false, madeVia: "basement" } });
        return carryOut(order, items);
      }
      case "POST orders/sudo": {
        // Never kept, not even here. "wrong" is the pretend wrong one.
        const password = new Uint8Array(await request.arrayBuffer());
        const wrong = new TextDecoder().decode(password) === "wrong";
        const given = password.length > 0;
        password.fill(0);
        const order = pending(one, Number(request.headers.get("x-card-rev")));
        if (!given || wrong) throw refuse("That isn't this Mac's admin password. Nothing was done.", 403);
        return carryOut(order, request.headers.get("x-items")?.split(","));
      }
      case "POST undo": {
        const row = find(state.audit, one, "row of the logbook"), request = undos.get(row.id);
        if (!request || row.undone) throw refuse("That can't be undone any more.", 409);
        const order = ask([request], true);
        put({ type: "basement.audit", row: { ...row, undone: true } });
        return order;
      }
      case "PATCH rules": {
        const rule = find(state.rules, one, "rule"), { on, accept } = await body<{ on?: boolean; accept?: true }>();
        put({ type: "basement.rule", rule: { ...rule, on: accept ? true : (on ?? rule.on), proposed: rule.proposed && !accept } });
        return null;
      }
      case "DELETE rules":
        put({ type: "basement.ruleRemoved", ruleId: find(state.rules, one, "rule").id });
        return null;
      case "POST notebook":
        put({ type: "basement.note", entry: { id: id("n"), text: (await body<{ text: string }>()).text, by: "you", reviewed: true, at: Date.now() } });
        return null;
      case "PATCH notebook":
        put({ type: "basement.note", entry: { ...find(state.notebook, one, "note"), ...(await body<{ text?: string; reviewed?: true }>()) } });
        return null;
      case "DELETE notebook":
        put({ type: "basement.noteRemoved", entryId: find(state.notebook, one, "note").id });
        return null;
      case "POST guarded": {
        const wish = await body<GuardRequest>();
        const said = "confirm" in wish ? find(state.suggested, wish.confirm, "suggestion") : null;
        const { name, ...where } = "add" in wish ? wish.add : { name: said!.name };
        changed({
          guarded: [...state.guarded, { id: said?.id ?? id("guard"), name, to: said ? "service" : "mac", why: said ? "You said it's yours" : `You added it: ${Object.values(where).join(", ")}`, manual: true }],
          suggested: state.suggested.filter((suggestion) => suggestion !== said),
        });
        return null;
      }
      case "DELETE guarded":
        if (!find(state.guarded, one, "label").manual) throw refuse("compAIny found that by itself, so it stays protected.", 403);
        changed({ guarded: state.guarded.filter((guarded) => guarded.id !== one) });
        return null;
      case "PATCH settings":
        put({ type: "basement.settings", settings: { ...state.settings, ...(await body<Partial<BasementSettings>>()) } });
        return null;
      case "POST rescan": {
        const { parts } = await body<{ parts: Part[] }>();
        await Bun.sleep(800);
        if (parts.includes("drawers")) changed({ drawers: state.drawers.map((drawer) => ({ ...drawer, checkedAt: Date.now() })) });
        if (parts.includes("reclaimable")) changed({ reclaimable: state.reclaimable.map((kind) => ({ ...kind, scannedAt: Date.now() })) });
        return null;
      }
      default:
        throw refuse("There's nothing here.", 404);
    }
  }
  return { api, live };
}
const sinceStart = Date.now();
