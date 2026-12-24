import type { Agent, Effort, Role } from "../../shared/types.ts";

/** Everybody who can be hired. */
type Hireable = Exclude<Role, "architect" | "junior_dev">;

const DEFAULTS: Record<Hireable, { model: string; effort: Effort }> = {
  pm: { model: "claude-sonnet-5-5", effort: "medium" },
  senior_dev: { model: "claude-opus-5-6", effort: "high" },
  uiux: { model: "claude-opus-5-6", effort: "medium" },
  reviewer: { model: "claude-opus-5-6", effort: "high" },
  // Another model than the Code Reviewer's, because each finds faults that the other misses.
  qa: { model: "claude-sonnet-5-6", effort: "high" },
  infosec: { model: "claude-opus-5-6", effort: "high" },
  muse: { model: "claude-opus-5-5", effort: "medium" },
  // Never used, because the Janitor has no turns.
  janitor: { model: "claude-sonnet-5-5", effort: "low" },
  coach: { model: "claude-opus-5-5", effort: "medium" },
};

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
export function newAgent(companyId: string, role: Hireable, team: Agent[]): Agent {
  return {
    id: crypto.randomUUID(),
    companyId,
    role,
    name: pick(NAMES, team.map(({ name }) => name)),
    personality: pick(PERSONALITIES, team.map(({ personality }) => personality)),
    ...DEFAULTS[role],
    spriteSeed: Math.floor(Math.random() * 2 ** 31),
    activity: { state: "idle", detail: null, cardId: null, taskId: null, since: Date.now() },
  };
}

export function newTeam(companyId: string): Agent[] {
  const team: Agent[] = [];
  for (const role of Object.keys(DEFAULTS) as Hireable[]) if (role !== "infosec") team.push(newAgent(companyId, role, team));
  return team;
}
