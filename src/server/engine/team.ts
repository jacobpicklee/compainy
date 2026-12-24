import type { Agent, Effort, Role, Worker } from "../../shared/types.ts";

const DEFAULTS: Record<Role, { model: string; effort: Effort }> = {
  pm: { model: "claude-sonnet-5-6", effort: "medium" },
  senior_dev: { model: "claude-opus-5-6", effort: "high" },
  uiux: { model: "claude-opus-5-6", effort: "medium" },
  reviewer: { model: "claude-opus-5-6", effort: "high" },
  // Another model than the Code Reviewer's, because each finds faults that the other misses.
  qa: { model: "claude-sonnet-5-6", effort: "high" },
  // Never used, because the Janitor has no turns.
  janitor: { model: "claude-sonnet-5-5", effort: "low" },
};

/** Who works at a new company. Two developers, so that two cards can be built at the same time. */
const TEAM: Role[] = ["pm", "senior_dev", "senior_dev", "uiux", "reviewer", "qa", "janitor"];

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

/** One that isn't taken yet, if there is any. */
function pick(from: string[], taken: string[]): string {
  const free = from.filter((item) => !taken.includes(item));
  const choice = free.length ? free : from;
  return choice[Math.floor(Math.random() * choice.length)]!;
}

/** Somebody new, who isn't like the others in the team. */
export function newAgent(companyId: string, role: Role, team: Agent[]): Worker {
  const seed = Math.floor(Math.random() * 2 ** 30) * 2;
  // The lowest bit picks between a role's two hairstyles, so two with the same job don't look the same.
  const twin = team.find((other) => other.role === role);
  const bit = twin ? 1 - (Math.abs(twin.spriteSeed) % 2) : Math.round(Math.random());
  return {
    id: crypto.randomUUID(),
    companyId,
    role,
    name: pick(NAMES, team.map(({ name }) => name)),
    personality: pick(PERSONALITIES, team.map(({ personality }) => personality)),
    ...DEFAULTS[role],
    spriteSeed: seed + bit,
    activity: { state: "idle", detail: null, cardId: null, taskId: null, since: Date.now() },
  };
}

export function newTeam(companyId: string): Agent[] {
  const team: Agent[] = [];
  for (const role of TEAM) team.push(newAgent(companyId, role, team));
  return team;
}

/** The second developer, for a company from when there was one. They work the way the owner has set up the first. */
export function missingDeveloper(companyId: string, team: Agent[]): Worker | null {
  const [first, second] = team.filter(({ role }) => role === "senior_dev");
  return first && !second ? { ...newAgent(companyId, "senior_dev", team), model: first.model, effort: first.effort } : null;
}
