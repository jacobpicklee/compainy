import { access } from "./access.ts";
import type {
  Addresses, Agent, Card, CardDiff, Cleaning, Company, CompanyEvent, CompanySnapshot, CompanySummary, CreateCardRequest,
  CreateCompanyRequest, DecorateRequest, EngineStatus, Idea, Message, PassRequest, RequestChangesRequest, SendMessageRequest, Settings, StaffRequest, TellRequest,
  UpdateAgentRequest, UpdateCompanyRequest,
} from "../../shared/types.ts";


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

async function call<T>(method: string, path: string, body?: unknown, key = access.key(), timeout = method === "GET" ? READ_TIMEOUT : 0): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(key !== null && { authorization: `Bearer ${key}` }), ...(body !== undefined && { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal: timeout ? AbortSignal.timeout(timeout) : undefined,
    });
  } catch {
    throw new ApiError(UNREACHABLE, 0);
  }
  const isPicture = response.headers.get("content-type") === "image/png";
  const data: unknown = await (isPicture ? response.blob() : response.json()).catch(() => null);
  const error = (data as { error?: unknown } | null)?.error;
  // compAIny explains every refusal. Without that, it was Tailscale that answered, for a server it can't reach.
  if (data === null || (!response.ok && typeof error !== "string")) throw new ApiError(UNREACHABLE, 0);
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
  makeCard: (ideaId: string) => call<Card>("POST", `/ideas/${id(ideaId)}/card`),
  pass: (ideaId: string, body: PassRequest) => call<Idea>("POST", `/ideas/${id(ideaId)}/pass`, body),
};
