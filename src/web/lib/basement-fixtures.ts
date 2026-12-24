// A small basement for the tests.
import type { AuditRow, BasementEventBody, BasementSnapshot, OrderItem, WorkOrder } from "../../shared/basement.ts";
import { BASEMENT } from "../../shared/basement.ts";
import type { CompanyEvent } from "../../shared/types.ts";
import { bare } from "../dev/basement-sample.ts";

export const NOW = Date.UTC(2026, 11, 24, 12);
export const basementSnapshot = (change: Partial<BasementSnapshot> = {}): BasementSnapshot => ({ ...bare(NOW), seq: 10, ...change });
export const basementEvent = (seq: number, body: BasementEventBody): CompanyEvent => ({ seq, companyId: BASEMENT, at: NOW, body });
export const item = (change: Partial<OrderItem> = {}): OrderItem => ({ id: "i0", action: "app_quit", text: "Quit Steam", detail: "", tier: "T1", frees: null, localOnly: false, admin: false, result: null, ...change });
export const order = (change: Partial<WorkOrder> = {}): WorkOrder => ({
  id: "o1", title: "Quit Steam", why: "", tier: "T1", state: "pending", items: [item()], localOnly: false, admin: false, undo: "", proposedBy: "tech", at: NOW, expiresAt: NOW + 60_000, answeredBy: null, rev: 1, ...change,
});
export const row = (id: string, at: number, change: Partial<AuditRow> = {}): AuditRow => ({ id, at, tool: "app_quit", tier: "T1", what: id, decision: "allowed", by: "tech", result: "", undo: null, undone: false, ...change });
