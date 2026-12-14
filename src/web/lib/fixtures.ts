// Small valid objects for tests.
import type { Agent, Card, Company, CompanyEvent, CompanySnapshot, EventBody, Idea, Message, Task, Turn } from "../../shared/types.ts";

export const company: Company = {
  id: "co", name: "Pocket Garden", repoPath: "~/garden", defaultBranch: "main", paused: false, createdAt: 0,
  settings: { autoMerge: false, dailyBudgetUsd: 20, maxQaFailures: 3, allowedDomains: [], readPaths: [], writePaths: [], copyPaths: [] },
};

export const agent = (more: Partial<Agent> = {}): Agent => ({
  id: "pm", companyId: "co", role: "pm", name: "Mabel", personality: "", model: "claude-sonnet-5-5", effort: "medium", spriteSeed: 1,
  activity: { state: "idle", detail: null, cardId: null, taskId: null, since: 0 }, ...more,
});

export const card = (more: Partial<Card> = {}): Card => ({
  id: "c1", companyId: "co", number: 1, title: "Undo", body: "", column: "inbox", needsYou: null, requirements: null, design: null,
  report: null, branch: null, createdAt: 0, updatedAt: 0, ...more,
});

export const task = (more: Partial<Task> = {}): Task => ({
  id: "t1", companyId: "co", cardId: "c1", number: 1, title: "Store it", description: "", acceptance: [], assigneeId: "pm", dependsOn: [],
  status: "todo", branch: null, qaFailures: 0, escalations: 0, summary: null, qaReport: null, createdAt: 0, updatedAt: 0, ...more,
});

export const idea = (more: Partial<Idea> = {}): Idea => ({
  id: "i1", companyId: "co", number: 1, title: "A frost warning", body: "", status: "open", reason: null, cardId: null, createdAt: 0, updatedAt: 0, ...more,
});

export const message = (more: Partial<Message> = {}): Message => ({
  id: "m1", companyId: "co", cardId: "c1", taskId: null, from: "pm", to: "user", kind: "question", body: "Which?", bubble: null,
  replyTo: null, answeredAt: null, createdAt: 0, ...more,
});

export const turn = (more: Partial<Turn> = {}): Turn => ({
  id: "u1", companyId: "co", agentId: "pm", cardId: "c1", taskId: null, job: "pm.review", startedAt: 0, endedAt: null, outcome: null,
  error: null, usage: null, ...more,
});

export const event = (seq: number, body: EventBody, more: Partial<CompanyEvent> = {}): CompanyEvent => ({ seq, companyId: "co", at: 0, body, ...more });

export const snapshot = (more: Partial<CompanySnapshot> = {}): CompanySnapshot => ({
  company, agents: [agent()], cards: [card()], tasks: [], ideas: [], messages: [], turns: [], todayUsd: 0, lastSeq: 10, ...more,
});
