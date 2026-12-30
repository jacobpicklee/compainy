// The API, the WebSocket and the website. Only this computer can reach it, and
// what Tailscale Serve passes on from the owner's other devices. Only pages it
// served itself may use it, and only with the owner's key.
import type { HTMLBundle, Server, ServerWebSocket } from "bun";
import { z } from "zod";
import { SOCKET_PROTOCOL } from "../shared/auth.ts";
import { type ActionRequest, type ActRequest, type AnswerRequest, BASEMENT, type BasementSettings, type GuardRequest, type ModeRequest, type SayRequest } from "../shared/basement.ts";
import { type Addresses, type ClientMessage, type CompanyEvent, type EngineStatus, HAIRSTYLES, OPTIONAL_ROLES, type ServerMessage } from "../shared/types.ts";
import type { Basement } from "./basement/index.ts";
import { RANGE_IDS, SERIES } from "./basement/observe/history.ts";
import type { Engine } from "./engine/index.ts";
import { cleaning, cleanNow } from "./engine/janitor.ts";
import { messageOf, Refusal } from "./errors.ts";
import { hasKey } from "./key.ts";
import { pictureFile } from "./pictures.ts";
import type { ServeAddresses } from "./tailscale.ts";
import { parseTheme } from "./theme.ts";

const name = z.string().trim().min(1).max(100);
const body = z.string().trim().min(1).max(100_000);

const branch = z.string().trim().min(1).max(250);
const paths = z.array(z.string().trim().min(1).max(4000)).max(50);

const companySettings = z
  .object({
    autoMerge: z.boolean(),
    dailyBudgetUsd: z.number().min(0).max(100_000),
    allowedDomains: z
      .array(z.string().trim().toLowerCase().regex(/^(\*\.)?([a-z0-9-]+\.)*[a-z0-9-]+$/, { error: ({ input }) => `"${input}" isn't a host. Write it like example.com or *.example.com, without https:// or a path.` }))
      .max(200),
    readPaths: paths,
    writePaths: paths,
    copyPaths: paths,
    localPorts: z.array(z.number().int().min(1).max(65_535)).max(50),
    deployCommand: z.string().trim().max(2000),
    checkCommand: z.string().trim().max(2000),
    // Whether they make sense is checked with the repository at hand.
    cleaning: z.array(z.object({ path: z.string().trim().min(1).max(4000), keep: z.number(), days: z.number(), overGb: z.number().nullable() })).max(50),
  })
  .partial();

const modelName = z.string().regex(/^[\w.:@/[\]-]{1,200}$/, "That isn't a model name.");
const colour = z.string().regex(/^#[0-9a-f]{6}$/i, "That isn't a colour. Write it like #34436e.");
const itemIds = z.array(z.string().min(1).max(100)).min(1).max(25);

const schemas = {
  createCompany: z.object({ name, repoPath: z.string().trim().min(1).max(4000), createRepo: z.boolean().optional(), defaultBranch: branch.optional() }),
  updateCompany: z.object({ name: name.optional(), defaultBranch: branch.optional(), paused: z.boolean().optional(), settings: companySettings.optional(), theme: z.unknown().transform((theme) => (theme === null ? null : parseTheme(theme))).optional() }),
  decorate: z.object({ wish: z.string().trim().max(2000).optional() }),
  staff: z.object({ role: z.enum(OPTIONAL_ROLES), hired: z.boolean() }),
  updateAgent: z.object({
    name: name.optional(),
    model: modelName.optional(),
    effort: z.enum(["low", "medium", "high", "xhigh", "max"]).optional(),
  }),
  createCard: z.object({ title: z.string().trim().min(1).max(300), body: z.string().max(100_000) }),
  sendMessage: z.object({ to: z.string().min(1), body, replyTo: z.string().min(1).optional() }),
  tell: z.object({ body }),
  requestChanges: z.object({ body }),
  settings: z
    .object({ maxConcurrentTurns: z.number().int().min(1).max(20), usagePauseAt: z.number().gt(0).max(1), turnMemoryGb: z.number().min(1).max(1024).nullable(), christmas: z.enum(["auto", "on", "off"]), owner: z.object({ hair: z.enum(HAIRSTYLES), hairColour: colour, skin: colour, suit: colour }) })
    .partial(),
  // How long a message may be is the tech's to say.
  say: z.object({ text: z.string().max(100_000) }) satisfies z.ZodType<SayRequest>,
  rescan: z.object({ parts: z.array(z.enum(["drawers", "reclaimable", "volumes", "cage", "startup", "locks", "ports", "guarded", "suggested"])).min(1).max(9) }),
  guard: z.union([
    z.object({ confirm: z.string().min(1).max(5000) }),
    z.object({ add: z.object({ name, path: z.string().trim().min(1).max(4000).optional(), bundleId: name.optional(), label: z.string().trim().min(1).max(250).optional() }) }),
  ]) satisfies z.ZodType<GuardRequest>,
  // Which actions there are, and what each takes, is the policy's to say.
  act: z.object({
    items: z.array(z.object({ action: z.string().max(100), params: z.record(z.string(), z.unknown()) })).min(1).max(25) as unknown as z.ZodType<ActionRequest[]>,
    override: z.boolean().optional(),
  }) satisfies z.ZodType<ActRequest>,
  answer: z.object({ answer: z.enum(["approve", "deny"]), items: itemIds.optional(), always: z.boolean().optional(), rev: z.number().int().min(1) }) satisfies z.ZodType<AnswerRequest>,
  mode: z.object({ mode: z.enum(["observe", "assist", "autopilot"]).optional(), paused: z.boolean().optional() }) satisfies z.ZodType<ModeRequest>,
  rule: z.object({ on: z.boolean().optional(), accept: z.literal(true).optional() }),
  note: z.object({ text: z.string().max(10_000) }),
  changeNote: z.object({ text: z.string().max(10_000).optional(), reviewed: z.literal(true).optional() }),
  basementSettings: z
    .strictObject({
      quietHours: z.union([z.literal(""), z.string().regex(/^([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d$/, "Write quiet hours like 23:00-08:00.")]),
      maxNoticesPerHour: z.number().int().min(0).max(100),
      localOnlyLoopback: z.boolean(),
      idleQuitHours: z.number().min(1).max(720),
      model: modelName,
      effort: z.enum(["low", "medium", "high", "xhigh", "max"]),
      dailyBudgetUsd: z.number().min(0).max(100_000),
    })
    .partial() satisfies z.ZodType<Partial<BasementSettings>>,
};
/** With the admin password, everything but the password itself is in the headers. */
const passwordHeaders = z.object({ rev: z.coerce.number().int().min(1), items: itemIds.optional() });
const auditQuery = z.object({ before: z.coerce.number().int().min(0).optional(), q: z.string().max(200).optional() });
const MAX_PASSWORD = 1024;
const historyQuery = z.object({ series: z.enum(SERIES), range: z.enum(RANGE_IDS) });

const clientMessage = z.object({
  type: z.literal("subscribe"),
  companyId: z.string(),
  after: z.number().int().min(0),
}) satisfies z.ZodType<ClientMessage>;

const eventsQuery = z.object({
  after: z.coerce.number().int().min(0).default(0),
  limit: z.coerce.number().int().min(1).max(1000).default(500),
});

interface SocketData {
  companyId: string | null;
  /** Ends what the basement sends it. */
  leave?: () => void;
}
type Socket = ServerWebSocket<SocketData>;

export interface ServerOptions {
  engine: Engine;
  /** Without it, everything about the basement is refused. */
  basement?: Basement | undefined;
  port: number;
  /** Wanted for everything but the website's own files. See shared/auth.ts. */
  key: string;
  /** The website. Without it, only the API is served. */
  website?: HTMLBundle;
  /** Where Tailscale Serve passes traffic to this server. Without it, only this computer is let in. */
  addresses?: ServeAddresses;
  development?: boolean;
}

export function startServer({ engine, basement, port, key, website, addresses, development = false }: ServerOptions): Server<SocketData> {
  const { store } = engine;
  const sockets = new Set<Socket>();
  const send = (socket: Socket, message: ServerMessage) => socket.send(JSON.stringify(message));

  // ---- Who may ask

  const refusal = async (request: Request, server: Server<SocketData>): Promise<Response | null> => {
    const host = request.headers.get("host") ?? "";
    const local = host === `127.0.0.1:${server.port}` || host === `localhost:${server.port}`;
    // Another site can point its own name at 127.0.0.1, but the browser then sends that name.
    if (!local && !(await addresses?.has(host))) return fail("compAIny doesn't answer at this address.", 403);
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== `${local ? "http" : "https"}://${host}`) {
      return fail("Other websites can't use compAIny.", 403);
    }
    // Catches reads by other sites, which browsers send without an Origin. Apps at other ports count as "same-site".
    if (/^(cross|same)-site$/.test(request.headers.get("sec-fetch-site") ?? "")) return fail("Other websites can't use compAIny.", 403);
    if (!hasKey(request, key)) return fail("This needs the access key. Run `bun run open`, or use the link the server printed when it started.", 401);
    return null;
  };

  const route =
    <P extends string>(handler: (request: Bun.BunRequest<P>) => unknown) =>
    async (request: Bun.BunRequest<P>, server: Server<SocketData>): Promise<Response> => {
      const refused = await refusal(request, server);
      if (refused) return refused;
      server.timeout(request, 0); // Approving or cancelling may wait for git on a large repository.
      try {
        const result = await handler(request);
        return result instanceof Response ? result : Response.json(result);
      } catch (error) {
        if (error instanceof Refusal) return fail(error.message, error.status);
        console.error(`${request.method} ${new URL(request.url).pathname} failed:`, error);
        return fail(`Something went wrong: ${messageOf(error)}`, 500);
      }
    };

  const downstairs = (): Basement => {
    if (!basement) throw new Refusal("The basement is closed. The server's log says why.", 503);
    return basement;
  };

  /** The browser is on this Mac, and not on another device over Tailscale. */
  const loopback = (request: Request) => /^(127\.0\.0\.1|localhost):\d+$/.test(request.headers.get("host") ?? "");

  /** The admin password is the raw body. It's passed on as bytes, overwritten here too, and is in nothing that is thrown. */
  const withPassword = async (request: Bun.BunRequest<"/api/basement/orders/:id/sudo">) => {
    const { acting } = downstairs();
    const { headers } = request;
    // Any program with the key could send the rest. A browser always says which page asks, and `refusal` compared it.
    if (headers.get("origin") === null) throw new Refusal("The admin password is only taken from the basement's own page.", 403);
    if (headers.get("content-type") !== "application/octet-stream") throw new Refusal("The admin password is sent as plain bytes.", 415);
    const answer = check({ rev: headers.get("x-card-rev"), items: headers.get("x-items")?.split(",") }, passwordHeaders);
    if (!(Number(headers.get("content-length")) <= MAX_PASSWORD)) throw new Refusal("That's too long for a password.", 413);
    const password = new Uint8Array(await request.arrayBuffer());
    try {
      return await acting.answerWithPassword(request.params.id, password, answer, { via: "basement", loopback: loopback(request) });
    } finally {
      password.fill(0);
    }
  };

  // ---- The API. See shared/types.ts, and shared/basement.ts.

  const api = {
    "/api/status": { GET: route(() => engine.status()) },
    "/api/addresses": { GET: route(async (): Promise<Addresses> => ({ addresses: (await addresses?.list()) ?? [] })) },
    "/api/settings": { PATCH: route(async (request) => engine.updateSettings(await read(request, schemas.settings))) },
    "/api/companies": {
      GET: route(() => engine.companies()),
      POST: route(async (request) => engine.createCompany(await read(request, schemas.createCompany))),
    },
    "/api/companies/:id": {
      GET: route<"/api/companies/:id">((request) => engine.snapshot(request.params.id)),
      PATCH: route<"/api/companies/:id">(async (request) =>
        engine.updateCompany(request.params.id, await read(request, schemas.updateCompany)),
      ),
    },
    "/api/companies/:id/decorate": {
      POST: route<"/api/companies/:id/decorate">(async (request) =>
        engine.decorate(request.params.id, await read(request, schemas.decorate)),
      ),
    },
    "/api/companies/:id/staff": {
      POST: route<"/api/companies/:id/staff">(async (request) =>
        engine.staff(request.params.id, await read(request, schemas.staff)),
      ),
    },
    "/api/companies/:id/cleaning": {
      GET: route<"/api/companies/:id/cleaning">((request) => cleaning(engine, request.params.id)),
      POST: route<"/api/companies/:id/cleaning">((request) => cleanNow(engine, request.params.id)),
    },
    "/api/companies/:id/cards": {
      POST: route<"/api/companies/:id/cards">(async (request) =>
        engine.createCard(request.params.id, await read(request, schemas.createCard)),
      ),
    },
    "/api/companies/:id/messages": {
      POST: route<"/api/companies/:id/messages">(async (request) =>
        engine.tell(request.params.id, (await read(request, schemas.tell)).body),
      ),
    },
    "/api/companies/:id/events": {
      GET: route<"/api/companies/:id/events">((request) => {
        engine.company(request.params.id);
        const query = check(Object.fromEntries(new URL(request.url).searchParams), eventsQuery);
        return store.events(request.params.id, query.after, query.limit);
      }),
    },
    "/api/agents/:id": {
      PATCH: route<"/api/agents/:id">(async (request) =>
        engine.updateAgent(request.params.id, await read(request, schemas.updateAgent)),
      ),
    },
    "/api/cards/:id/messages": {
      POST: route<"/api/cards/:id/messages">(async (request) =>
        engine.sendMessage(request.params.id, await read(request, schemas.sendMessage)),
      ),
    },
    "/api/cards/:id/request-changes": {
      POST: route<"/api/cards/:id/request-changes">(async (request) =>
        engine.requestChanges(request.params.id, (await read(request, schemas.requestChanges)).body),
      ),
    },
    "/api/cards/:id/approve": { POST: route<"/api/cards/:id/approve">((request) => engine.approve(request.params.id)) },
    "/api/cards/:id/retry": { POST: route<"/api/cards/:id/retry">((request) => engine.retry(request.params.id)) },
    "/api/cards/:id/cancel": { POST: route<"/api/cards/:id/cancel">((request) => engine.cancel(request.params.id)) },
    "/api/cards/:id/diff": { GET: route<"/api/cards/:id/diff">((request) => engine.diff(request.params.id)) },
    "/api/pictures/:id": {
      GET: route<"/api/pictures/:id">(async (request) => {
        const file = pictureFile(engine.home, request.params.id);
        if (!file || !(await file.exists())) throw new Refusal("That picture doesn't exist.", 404);
        // The file behind an id never changes.
        return new Response(file, { headers: { "content-type": "image/png", "x-content-type-options": "nosniff", "cache-control": "private, max-age=31536000, immutable" } });
      }),
    },
    "/api/basement": { GET: route(() => downstairs().snapshot()) },
    "/api/basement/history": {
      GET: route((request) => {
        const { series, range } = check(Object.fromEntries(new URL(request.url).searchParams), historyQuery);
        return downstairs().read(series, range);
      }),
    },
    "/api/basement/processes/:pid": {
      GET: route<"/api/basement/processes/:pid">((request) => downstairs().process(check(Number(request.params.pid), z.number().int().min(1)))),
    },
    "/api/basement/rescan": {
      POST: route(async (request) => {
        await downstairs().rescan((await read(request, schemas.rescan)).parts);
        return {};
      }),
    },
    "/api/basement/guarded": { POST: route(async (request) => downstairs().protect(await read(request, schemas.guard))) },
    "/api/basement/guarded/:id": {
      DELETE: route<"/api/basement/guarded/:id">((request) => {
        downstairs().unprotect(request.params.id);
        return {};
      }),
    },
    "/api/basement/audit": {
      GET: route((request) => {
        const { before, q } = check(Object.fromEntries(new URL(request.url).searchParams), auditQuery);
        return downstairs().acting.logbook.read({ ...(before !== undefined && { before }), ...(q && { q }) });
      }),
    },
    "/api/basement/messages": { POST: route(async (request) => downstairs().tech.say((await read(request, schemas.say)).text, "basement")) },
    "/api/basement/conversation/new": { POST: route(() => done(downstairs().tech.newConversation("basement"))) },
    "/api/basement/stop": { POST: route(() => done(downstairs().tech.stop())) },
    "/api/basement/mode": { POST: route(async (request) => done(downstairs().acting.setMode(await read(request, schemas.mode), "basement"))) },
    "/api/basement/actions": { POST: route(async (request) => downstairs().acting.act(await read(request, schemas.act), { loopback: loopback(request) })) },
    "/api/basement/orders/:id": {
      POST: route<"/api/basement/orders/:id">(async (request) =>
        downstairs().acting.answer(request.params.id, await read(request, schemas.answer), { via: "basement", loopback: loopback(request) }),
      ),
    },
    "/api/basement/orders/:id/sudo": { POST: route<"/api/basement/orders/:id/sudo">(withPassword) },
    "/api/basement/undo/:auditId": {
      POST: route<"/api/basement/undo/:auditId">((request) => downstairs().acting.undo(request.params.auditId, { loopback: loopback(request) })),
    },
    "/api/basement/rules/:id": {
      PATCH: route<"/api/basement/rules/:id">(async (request) => downstairs().acting.rules.change(request.params.id, await read(request, schemas.rule))),
      DELETE: route<"/api/basement/rules/:id">((request) => done(downstairs().acting.rules.remove(request.params.id))),
    },
    "/api/basement/notebook": { POST: route(async (request) => downstairs().acting.notebook.add((await read(request, schemas.note)).text, "you").entry) },
    "/api/basement/notebook/:id": {
      PATCH: route<"/api/basement/notebook/:id">(async (request) => downstairs().acting.notebook.change(request.params.id, await read(request, schemas.changeNote), "you")),
      DELETE: route<"/api/basement/notebook/:id">((request) => done(downstairs().acting.notebook.remove(request.params.id, "you"))),
    },
    "/api/basement/settings": { PATCH: route(async (request) => done(downstairs().acting.records.change(await read(request, schemas.basementSettings)))) },
    "/api/*": route(() => {
      throw new Refusal("There is nothing at this address.", 404);
    }),
  };

  // ---- Live events

  const subscribe = (socket: Socket, { companyId, after }: ClientMessage) => {
    socket.data.companyId = null;
    socket.data.leave?.();
    delete socket.data.leave;
    if (companyId === BASEMENT) downstairs();
    else if (!store.company(companyId)) throw new Refusal("That company doesn't exist.");
    // Happens when the data folder was replaced. The website then loads everything again.
    if (!store.hasEventsSince(after)) throw new Refusal("The event log doesn't go on from there. Load the company again.");
    // Nothing else runs between reading the log and subscribing, so no event is missed or sent twice.
    for (let seq = after; ; ) {
      const events = store.events(companyId, seq, 1000);
      for (const event of events) send(socket, { type: "event", event });
      if (events.length < 1000) break;
      seq = events.at(-1)!.seq;
    }
    socket.data.companyId = companyId;
    if (companyId === BASEMENT) socket.data.leave = downstairs().watch((live) => send(socket, { type: "basement.live", live }));
  };

  // Not stored, so it has no number.
  const statusEvent = (status: EngineStatus): CompanyEvent => ({
    seq: 0,
    companyId: null,
    at: Date.now(),
    body: { type: "engine.status", status },
  });

  store.onCommit((events) => {
    for (const event of events) {
      for (const socket of sockets) if (socket.data.companyId === event.companyId) send(socket, { type: "event", event });
    }
  });
  engine.onStatus((status) => {
    const event = statusEvent(status);
    for (const socket of sockets) send(socket, { type: "event", event });
  });

  return Bun.serve<SocketData>({
    hostname: "127.0.0.1",
    port,
    development: development && { hmr: true, console: false },
    maxRequestBodySize: 1024 * 1024,
    idleTimeout: 120,
    routes: {
      ...api,
      "/ws": async (request: Request, server: Server<SocketData>) =>
        (await refusal(request, server)) ??
        (server.upgrade(request, { data: { companyId: null }, headers: { "sec-websocket-protocol": SOCKET_PROTOCOL } }) ? undefined : fail("This address is for WebSockets.", 426)),
      "/*": website ?? new Response("The website isn't part of this build. The API is at /api.\n", { status: 404 }),
    } as Bun.Serve.Routes<SocketData, string>,
    error(error) {
      console.error(error);
      return fail("Something went wrong.", 500);
    },
    websocket: {
      // A browser that falls this far behind is cut off, reconnects and catches up from the log.
      backpressureLimit: 64 * 1024 * 1024,
      closeOnBackpressureLimit: true,
      maxPayloadLength: 64 * 1024,
      open(socket) {
        sockets.add(socket);
        send(socket, { type: "event", event: statusEvent(engine.status()) });
      },
      close(socket) {
        sockets.delete(socket);
        socket.data.leave?.();
      },
      message(socket, data) {
        try {
          subscribe(socket, check(JSON.parse(String(data)), clientMessage));
        } catch (error) {
          send(socket, { type: "error", error: messageOf(error) });
        }
      },
    },
  });
}

/** For what has nothing to say: the change itself comes as an event. */
const done = (_: void) => new Response(null, { status: 204 });
const fail = (error: string, status: number) => Response.json({ error }, { status });

function check<T>(value: unknown, schema: z.ZodType<T>): T {
  const parsed = schema.safeParse(value);
  if (parsed.success) return parsed.data;
  // Messages of our own stand by themselves. Zod's need the name of the field.
  const problems = parsed.error.issues.map((issue) =>
    issue.path.length && issue.code !== "invalid_format" ? `${issue.path.join(".")}: ${issue.message}` : issue.message,
  );
  throw new Refusal(problems.join("; "), 400);
}

async function read<T>(request: Request, schema: z.ZodType<T>): Promise<T> {
  let value: unknown;
  try {
    value = await request.json();
  } catch {
    throw new Refusal("The request body isn't valid JSON.", 400);
  }
  return check(value, schema);
}
