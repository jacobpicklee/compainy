// What later stages of the basement fill in: acting, the policy, the tech and Discord. Until then
// the room gets it empty from here, and only from here. Whoever builds a part takes it out.
import type { BasementSnapshot } from "../../shared/basement.ts";

type Later = "mode" | "paused" | "tech" | "reclaimable" | "cage" | "refusals" | "rules" | "orders" | "happenings" | "chat" | "audit" | "notebook" | "notices" | "settings" | "permissions" | "discord";

export const later = (): Pick<BasementSnapshot, Later> => ({
  mode: "observe",
  paused: false,
  tech: { name: "Ozzie", state: "idle", doing: "Watching the racks", model: "claude-opus-5-6", usage: null },
  reclaimable: [],
  cage: [],
  refusals: [],
  rules: [],
  orders: [],
  happenings: [],
  chat: [],
  audit: [],
  notebook: [],
  notices: [],
  settings: { quietHours: "23:00-08:00", maxNoticesPerHour: 6, localOnlyLoopback: false, idleQuitHours: 8, model: "claude-opus-5-6", effort: "medium", dailyBudgetUsd: 10 },
  permissions: [],
  discord: null,
});
