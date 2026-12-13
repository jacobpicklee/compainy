import type { Agent, Effort, Role } from "../../shared/types.ts";

const ROLES: { role: Role; model: string; effort: Effort }[] = [
  { role: "pm", model: "claude-sonnet-5-5", effort: "medium" },
  { role: "architect", model: "claude-opus-5-5", effort: "high" },
  { role: "senior_dev", model: "claude-opus-5-5", effort: "high" },
  { role: "junior_dev", model: "claude-sonnet-5-5", effort: "low" },
  { role: "qa", model: "claude-sonnet-5-5", effort: "medium" },
];

const NAMES = [
  "Ada", "Bruno", "Chidi", "Dara", "Emi", "Farid", "Greta", "Hugo", "Iris", "Jun",
  "Kofi", "Lena", "Mika", "Nadia", "Otto", "Priya", "Quinn", "Rosa", "Sami", "Tove",
  "Uma", "Viktor", "Wren", "Yara", "Zeno",
];

const PERSONALITIES = [
  "cheerful and a little too fond of lists",
  "dry, unhurried, hard to surprise",
  "excitable, celebrates small wins",
  "calm, speaks in gardening metaphors",
  "curious about everything, always has tea",
  "blunt but kind",
  "quietly proud of tidy work",
  "a worrier who is usually right",
  "a hopeless punster",
  "formal, with flashes of mischief",
];

function pick<T>(from: T[], count: number): T[] {
  const left = [...from];
  return Array.from({ length: count }, () => left.splice(Math.floor(Math.random() * left.length), 1)[0]!);
}

export function newTeam(companyId: string): Agent[] {
  const names = pick(NAMES, ROLES.length);
  const personalities = pick(PERSONALITIES, ROLES.length);
  return ROLES.map(({ role, model, effort }, i) => ({
    id: crypto.randomUUID(),
    companyId,
    role,
    name: names[i]!,
    personality: personalities[i]!,
    model,
    effort,
    spriteSeed: Math.floor(Math.random() * 2 ** 31),
    activity: { state: "idle", detail: null, cardId: null, taskId: null, since: Date.now() },
  }));
}
