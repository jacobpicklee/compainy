import { access } from "./access.ts";
import type {
  Agent, Card, CardDiff, Company, CompanyEvent, CompanySnapshot, CompanySummary, CreateCardRequest,
  CreateCompanyRequest, EngineStatus, Message, RequestChangesRequest, SendMessageRequest, Settings,
  UpdateAgentRequest, UpdateCompanyRequest,
} from "../../shared/types.ts";


/** Its message is written for the owner to read. */
export class ApiError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

async function call<T>(method: string, path: string, body?: unknown, key = access.key()): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { ...(key !== null && { authorization: `Bearer ${key}` }), ...(body !== undefined && { "content-type": "application/json" }) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new ApiError("Can't reach compAIny. Check that it's still running on this Mac, then try again.", 0);
  }
  access.answered(key, response.status !== 401);
  const data: unknown = await response.json().catch(() => null);
  if (response.ok && data !== null) return data as T;
  const error = (data as { error?: unknown } | null)?.error;
  throw new ApiError(typeof error === "string" ? error : `Something went wrong (error ${response.status}). Try again.`, response.status);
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
      throw error.status === 401 ? new ApiError("That key doesn't work here. Run bun run open for the right one.", 401) : error;
    });
  },
  diff: (cardId: string) => call<CardDiff>("GET", `/cards/${id(cardId)}/diff`),

  createCompany: (body: CreateCompanyRequest) => call<Company>("POST", "/companies", body),
  updateCompany: (companyId: string, body: UpdateCompanyRequest) => call<Company>("PATCH", `/companies/${id(companyId)}`, body),
  updateAgent: (agentId: string, body: UpdateAgentRequest) => call<Agent>("PATCH", `/agents/${id(agentId)}`, body),
  updateSettings: (body: Partial<Settings>) => call<EngineStatus>("PATCH", "/settings", body),
  createCard: (companyId: string, body: CreateCardRequest) => call<Card>("POST", `/companies/${id(companyId)}/cards`, body),
  sendMessage: (cardId: string, body: SendMessageRequest) => call<Message>("POST", `/cards/${id(cardId)}/messages`, body),
  requestChanges: (cardId: string, body: RequestChangesRequest) => call<Card>("POST", `/cards/${id(cardId)}/request-changes`, body),
  approve: (cardId: string) => call<Card>("POST", `/cards/${id(cardId)}/approve`),
  retry: (cardId: string) => call<Card>("POST", `/cards/${id(cardId)}/retry`),
  cancel: (cardId: string) => call<Card>("POST", `/cards/${id(cardId)}/cancel`),
};
