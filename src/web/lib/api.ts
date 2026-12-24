import { access } from "./access.ts";
import type {
  ActRequest, AnswerRequest, AuditRow, BasementSettings, BasementSnapshot, GuardRequest, MetricsHistory, ModeRequest, ProcessDetail, Range, Said, SeriesId, WorkOrder,
} from "../../shared/basement.ts";
import type {
  Addresses, Agent, Card, CardDiff, Cleaning, Company, CompanyEvent, CompanySnapshot, CompanySummary, CreateCardRequest,
  CreateCompanyRequest, DecorateRequest, EngineStatus, Message, RequestChangesRequest, SendMessageRequest, Settings, StaffRequest, TellRequest,
  UpdateAgentRequest, UpdateCompanyRequest,
} from "../../shared/types.ts";
import type { Part } from "./basement.ts";

/** Its message is written for the owner to read. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const UNREACHABLE = location.hostname === "127.0.0.1"
  ? "Can't reach compAIny. Check that it's still running on this Mac, then try again."
  : "Can't reach compAIny. Check that it's running on your Mac, and that this device is connected to Tailscale. Then try again.";
/** A phone that just woke up can leave a request hanging. Reading is quick and safe to do again. */
const READ_TIMEOUT = 15_000;

/** A body of bytes goes as it is, and anything else as JSON. */
async function call<T>(method: string, path: string, body?: unknown, key = access.key(), timeout = method === "GET" ? READ_TIMEOUT : 0, headers: Record<string, string> = {}): Promise<T> {
  const raw = body instanceof Uint8Array ? (body as Uint8Array<ArrayBuffer>) : null;
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(key !== null && { authorization: `Bearer ${key}` }), ...(body !== undefined && { "content-type": raw ? "application/octet-stream" : "application/json" }), ...headers },
      body: body === undefined ? undefined : (raw ?? JSON.stringify(body)),
      signal: timeout ? AbortSignal.timeout(timeout) : undefined,
    });
  } catch {
    throw new ApiError(UNREACHABLE, 0);
  }
  const isPicture = response.headers.get("content-type") === "image/png";
  const data: unknown = response.status === 204 ? null : await (isPicture ? response.blob() : response.json()).catch(() => undefined);
  const error = (data as { error?: unknown } | null)?.error;
  // compAIny explains every refusal. Without that, it was Tailscale that answered, for a server it can't reach.
  if (data === undefined || (!response.ok && typeof error !== "string")) throw new ApiError(UNREACHABLE, 0);
  access.answered(key, response.status !== 401);
  if (response.ok) return data as T;
  throw new ApiError(error as string, response.status);
}

const id = encodeURIComponent;

export const api = {
  companies: () => call<CompanySummary[]>("GET", "/companies"),
  company: (companyId: string) => call<CompanySnapshot>("GET", `/companies/${id(companyId)}`),
  history: (companyId: string, after: number, limit: number) =>
    call<CompanyEvent[]>("GET", `/companies/${id(companyId)}/events?after=${after}&limit=${limit}`),
  status: () => call<EngineStatus>("GET", "/status"),
  /** Throws when the server doesn't take this key. */
  tryKey: async (key: string) => {
    await call<EngineStatus>("GET", "/status", undefined, key).catch((error: ApiError) => {
      throw error.status === 401 ? new ApiError("That key doesn't work any more. Get a new link from compAIny on your Mac.", 401) : error;
    });
  },
  addresses: () => call<Addresses>("GET", "/addresses"),
  // Git may need a while for this on a large repository.
  diff: (cardId: string) => call<CardDiff>("GET", `/cards/${id(cardId)}/diff`, undefined, undefined, 0),
  // A large one takes a while on a slow connection.
  picture: (pictureId: string) => call<Blob>("GET", `/pictures/${id(pictureId)}`, undefined, undefined, 60_000),

  createCompany: (body: CreateCompanyRequest) => call<Company>("POST", "/companies", body),
  updateCompany: (companyId: string, body: UpdateCompanyRequest) => call<Company>("PATCH", `/companies/${id(companyId)}`, body),
  decorate: (companyId: string, body: DecorateRequest) => call<Company>("POST", `/companies/${id(companyId)}/decorate`, body),
  // Adding up large folders takes a while.
  cleaning: (companyId: string) => call<Cleaning>("GET", `/companies/${id(companyId)}/cleaning`, undefined, undefined, 0),
  clean: (companyId: string) => call<Cleaning>("POST", `/companies/${id(companyId)}/cleaning`),
  staff: (companyId: string, body: StaffRequest) => call<Agent>("POST", `/companies/${id(companyId)}/staff`, body),
  updateAgent: (agentId: string, body: UpdateAgentRequest) => call<Agent>("PATCH", `/agents/${id(agentId)}`, body),
  updateSettings: (body: Partial<Settings>) => call<EngineStatus>("PATCH", "/settings", body),
  createCard: (companyId: string, body: CreateCardRequest) => call<Card>("POST", `/companies/${id(companyId)}/cards`, body),
  tell: (companyId: string, body: TellRequest) => call<Message>("POST", `/companies/${id(companyId)}/messages`, body),
  sendMessage: (cardId: string, body: SendMessageRequest) => call<Message>("POST", `/cards/${id(cardId)}/messages`, body),
  requestChanges: (cardId: string, body: RequestChangesRequest) => call<Card>("POST", `/cards/${id(cardId)}/request-changes`, body),
  approve: (cardId: string) => call<Card>("POST", `/cards/${id(cardId)}/approve`),
  retry: (cardId: string) => call<Card>("POST", `/cards/${id(cardId)}/retry`),
  cancel: (cardId: string) => call<Card>("POST", `/cards/${id(cardId)}/cancel`),
};

/** The basement: shared/basement.ts lists these. What comes back without a type here isn't used. */
export const basement = {
  // Its first look at the Mac may take a moment.
  snapshot: () => call<BasementSnapshot>("GET", "/basement"),
  history: (series: SeriesId, range: Range) => call<MetricsHistory>("GET", `/basement/history?series=${series}&range=${range}`),
  process: (pid: number) => call<ProcessDetail>("GET", `/basement/processes/${pid}`),
  audit: (query: { before?: number; q?: string }) => {
    const search = new URLSearchParams();
    if (query.before !== undefined) search.set("before", String(query.before));
    if (query.q) search.set("q", query.q);
    return call<AuditRow[]>("GET", `/basement/audit?${search}`);
  },
  say: (text: string) => call<Said>("POST", "/basement/messages", { text }),
  startOver: () => call<unknown>("POST", "/basement/conversation/new"),
  stop: () => call<unknown>("POST", "/basement/stop"),
  setMode: (body: ModeRequest) => call<unknown>("POST", "/basement/mode", body),
  act: (body: ActRequest) => call<WorkOrder>("POST", "/basement/actions", body),
  answer: (orderId: string, body: AnswerRequest) => call<WorkOrder>("POST", `/basement/orders/${id(orderId)}`, body),
  /** Approves with the admin password, which is overwritten here once it's sent. */
  approveAsAdmin: async (orderId: string, password: Uint8Array, rev: number, items?: string[]) => {
    try {
      return await call<WorkOrder>("POST", `/basement/orders/${id(orderId)}/sudo`, password, undefined, 0, { "x-card-rev": String(rev), ...(items && { "x-items": items.join(",") }) });
    } finally {
      password.fill(0);
    }
  },
  undo: (auditId: string) => call<WorkOrder>("POST", `/basement/undo/${id(auditId)}`),
  setRule: (ruleId: string, body: { on?: boolean; accept?: true }) => call<unknown>("PATCH", `/basement/rules/${id(ruleId)}`, body),
  removeRule: (ruleId: string) => call<unknown>("DELETE", `/basement/rules/${id(ruleId)}`),
  addNote: (text: string) => call<unknown>("POST", "/basement/notebook", { text }),
  setNote: (entryId: string, body: { text?: string; reviewed?: true }) => call<unknown>("PATCH", `/basement/notebook/${id(entryId)}`, body),
  removeNote: (entryId: string) => call<unknown>("DELETE", `/basement/notebook/${id(entryId)}`),
  guard: (body: GuardRequest) => call<unknown>("POST", "/basement/guarded", body),
  unguard: (guardedId: string) => call<unknown>("DELETE", `/basement/guarded/${id(guardedId)}`),
  updateSettings: (body: Partial<BasementSettings>) => call<unknown>("PATCH", "/basement/settings", body),
  rescan: (parts: Part[]) => call<unknown>("POST", "/basement/rescan", { parts }),
};
