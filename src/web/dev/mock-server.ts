// A pretend server for working on the website: `bun run dev:web`. Everything is
// in memory, it wants no key, and a script plays one company at work. It is not the real engine.
//   PORT=4601         where to listen
//   MOCK_SPEED=1      how fast the script runs
//   MOCK=empty        start with no companies and no Tailscale
//   MOCK=limits       start while work is held back by plan limits
import type { ServerWebSocket } from "bun";
import { SOCKET_PROTOCOL } from "../../shared/auth.ts";
import page from "../index.html";
import { AGREED, draw, FINISHED, MOCKUP } from "./pictures.ts";
import { greenhouse, guild, market } from "./themes.ts";
import { BIG_ACCEPTANCE, BIG_DESIGN, BIG_NAME, BIG_PATCH, BIG_PATH, BIG_REPORT, BIG_REQUIREMENTS, BIG_TASKS, BIG_TITLE } from "./big-project.ts";
import type { OfficeTheme } from "../../shared/theme.ts";
import { OPTIONAL_ROLES } from "../../shared/types.ts";
import type {
  Activity, Agent, Card, CardDiff, Cleaning, ClientMessage, Company, CompanyEvent, CompanySnapshot, CompanySummary,
  CreateCardRequest, CreateCompanyRequest, DecorateRequest, EngineStatus, EventBody, Finding, Idea, Leftover, Message, PassRequest, RequestChangesRequest, Role,
  SendMessageRequest, ServerMessage, Settings, StaffRequest, Task, TellRequest, Turn, UpdateAgentRequest, UpdateCompanyRequest, Verdict,
} from "../../shared/types.ts";

type Socket = ServerWebSocket<{ companyId: string | null }>;
const speed = Number(process.env.MOCK_SPEED ?? 1);
const minutesAgo = (n: number) => Date.now() - n * 60_000;

class Refused extends Error {
  constructor(message: string, readonly status = 400) {
    super(message);
  }
}

// ---- The world -------------------------------------------------------------

const companies = new Map<string, Company>();
const agents = new Map<string, Agent>();
const cards = new Map<string, Card>();
const tasks = new Map<string, Task>();
const ideas = new Map<string, Idea>();
const messages = new Map<string, Message>();
const turns = new Map<string, Turn>();
const events: CompanyEvent[] = [];
const spent = new Map<string, number>();
const sockets = new Set<Socket>();
const status: EngineStatus = {
  fake: true,
  runningTurns: 0,
  queuedJobs: 0,
  settings: { maxConcurrentTurns: 2, usagePauseAt: 0.8, turnMemoryGb: null, christmas: "auto" },
  usagePause: process.env.MOCK === "limits" ? { reason: "82% of your 5-hour limit is used", until: Date.now() + 95 * 60_000 } : null,
  planUsage: {
    five_hour: { utilization: process.env.MOCK === "limits" ? 0.82 : 0.31, resetsAt: Date.now() + 95 * 60_000 },
    seven_day: { utilization: 0.46, resetsAt: Date.now() + 3 * 86_400_000 },
  },
};

const send = (socket: Socket, message: ServerMessage) => void socket.send(JSON.stringify(message));

function emit(companyId: string | null, body: EventBody, at = Date.now()) {
  const event = structuredClone<CompanyEvent>({ seq: companyId ? events.length + 1 : 0, companyId, at, body });
  if (companyId) events.push(event);
  for (const socket of sockets) if (companyId === null || socket.data.companyId === companyId) send(socket, { type: "event", event });
}
const sendStatus = () => emit(null, { type: "engine.status", status });

// The Architect and the Junior Developer are only in the big company, whose old card names them.
const TEAM: [Role, string, string, string, Agent["effort"]][] = [
  ["pm", "Mabel", "Warm, tidy, loves a list", "claude-sonnet-5-5", "medium"],
  ["architect", "Anselm", "Thinks in boxes and arrows", "claude-opus-5-5", "high"],
  ["senior_dev", "Petra", "Calm and dry", "claude-opus-5-6", "high"],
  ["junior_dev", "Wick", "Eager, asks good questions", "claude-sonnet-5-5", "low"],
  ["qa", "Juno", "Kindly suspicious", "claude-opus-5-6", "high"],
  ["reviewer", "Odile", "Reads everything twice", "claude-opus-5-6", "high"],
  ["infosec", "Bram", "Trusts nobody, politely", "claude-opus-5-6", "high"],
  ["uiux", "Linnea", "Moves everything two pixels", "claude-opus-5-6", "medium"],
  ["muse", "Isolde", "Always somewhere else, then back with something", "claude-opus-5-5", "medium"],
  ["janitor", "Osric", "Hums while sweeping", "claude-haiku-5-5", "low"],
  ["coach", "Sunniva", "Claps for small things", "claude-opus-5-5", "medium"],
];

function addCompany(name: string, repoPath: string, defaultBranch = "main"): Company {
  const company: Company = {
    id: crypto.randomUUID().slice(0, 8), name, repoPath, defaultBranch, paused: false, createdAt: Date.now(),
    settings: { autoMerge: false, dailyBudgetUsd: 25, allowedDomains: ["registry.npmjs.org", "github.com"], readPaths: [], writePaths: [], copyPaths: [] },
  };
  companies.set(company.id, company);
  emit(company.id, { type: "company.updated", company });
  for (const [role] of TEAM) if (!["architect", "junior_dev", "infosec"].includes(role)) hire(company.id, role);
  return company;
}

/** Whoever had the job before comes back. */
function hire(companyId: string, role: Role): Agent {
  const spriteSeed = TEAM.findIndex(([other]) => other === role);
  const [, name, personality, model, effort] = TEAM[spriteSeed]!;
  const agent: Agent = [...agents.values()].find((a) => a.companyId === companyId && a.role === role) ?? {
    id: crypto.randomUUID(), companyId, role, name, personality, model, effort, spriteSeed,
    activity: { state: "idle", detail: null, cardId: null, taskId: null, since: Date.now() },
  };
  agent.away = false;
  agents.set(agent.id, agent);
  emit(companyId, { type: "agent.updated", agent });
  return agent;
}

function letGo(agent: Agent) {
  act(agent, "idle");
  agent.away = true;
  emit(agent.companyId, { type: "agent.updated", agent });
  return agent;
}

function decorate(company: Company, change: Pick<Company, "decorating"> & Partial<Company>) {
  Object.assign(company, change);
  emit(company.id, { type: "company.updated", company });
}

/** A designer takes a few seconds. One who is asked for something with "fail" in it doesn't manage. */
async function playDesigner(company: Company, wish = "") {
  decorate(company, { decorating: { state: "queued", error: null } });
  await Bun.sleep(2000 / speed);
  decorate(company, { decorating: { state: "working", error: null } });
  await Bun.sleep(6000 / speed);
  if (/fail/i.test(wish)) return decorate(company, { decorating: { state: "failed", error: "The designer tried twice and didn't hand in a theme." } });
  decorate(company, { decorating: null, theme: company.theme === market ? guild : market });
}

const team = (companyId: string, role: Role) => [...agents.values()].find((a) => a.companyId === companyId && a.role === role && !a.away)!;

function addCard(companyId: string, title: string, body: string, more: Partial<Card> = {}): Card {
  const number = [...cards.values()].filter((c) => c.companyId === companyId).length + 1;
  const card: Card = {
    id: crypto.randomUUID(), companyId, number, title, body, column: "inbox", needsYou: null, requirements: null, report: null, branch: null, createdAt: Date.now(), updatedAt: Date.now(), ...more,
  };
  cards.set(card.id, card);
  emit(companyId, { type: "card.updated", card }, card.createdAt);
  return card;
}

function setCard(card: Card, change: Partial<Card>) {
  Object.assign(card, change, { updatedAt: Date.now() });
  emit(card.companyId, { type: "card.updated", card });
  return card;
}

function addIdea(companyId: string, title: string, summary: string | undefined, body: string, hours: number, more: Partial<Idea> = {}) {
  const number = [...ideas.values()].filter((idea) => idea.companyId === companyId).length + 1;
  const at = minutesAgo(hours * 60);
  const idea: Idea = { id: crypto.randomUUID(), companyId, number, title, ...(summary && { summary }), body, status: "open", reason: null, cardId: null, createdAt: at, updatedAt: at, ...more };
  ideas.set(idea.id, idea);
  emit(companyId, { type: "idea.updated", idea }, at);
}

function setIdea(idea: Idea, change: Partial<Idea>) {
  Object.assign(idea, change, { updatedAt: Date.now() });
  emit(idea.companyId, { type: "idea.updated", idea });
  return idea;
}

function setTask(task: Task, change: Partial<Task>) {
  Object.assign(task, change, { updatedAt: Date.now() });
  emit(task.companyId, { type: "task.updated", task });
}

function say(card: Card, message: Pick<Message, "from" | "to" | "kind" | "body"> & Partial<Message>): Message {
  const full: Message = {
    id: crypto.randomUUID(), companyId: card.companyId, cardId: card.id, taskId: null, bubble: null, replyTo: null,
    answeredAt: null, createdAt: Date.now(), ...message,
  };
  messages.set(full.id, full);
  emit(card.companyId, { type: "message.updated", message: full }, full.createdAt);
  return full;
}

/** Something that isn't about a card. */
function tell(companyId: string, fields: Pick<Message, "from" | "to" | "kind" | "body"> & Partial<Message>): Message {
  const message: Message = { id: crypto.randomUUID(), companyId, cardId: null, taskId: null, bubble: null, replyTo: null, answeredAt: null, createdAt: Date.now(), ...fields };
  messages.set(message.id, message);
  emit(companyId, { type: "message.updated", message }, message.createdAt);
  return message;
}

function act(agent: Agent, state: Activity["state"], detail: string | null = null, card: Card | null = null, task: Task | null = null) {
  const works = (s: Activity["state"]) => s !== "idle" && s !== "waiting";
  if (works(state) !== works(agent.activity.state)) works(state) ? startTurn(agent, card, task) : endTurn(agent);
  agent.activity = { state, detail, cardId: card?.id ?? null, taskId: task?.id ?? null, since: Date.now() };
  emit(agent.companyId, { type: "agent.activity", agentId: agent.id, activity: agent.activity });
  const running = [...agents.values()].filter((a) => works(a.activity.state)).length;
  if (running !== status.runningTurns) {
    status.runningTurns = running;
    sendStatus();
  }
}

function addTurn(agent: Agent, card: Card | null, task: Task | null, job: string, more: Partial<Turn> = {}) {
  const turn: Turn = {
    id: crypto.randomUUID(), companyId: agent.companyId, agentId: agent.id, cardId: card?.id ?? null, taskId: task?.id ?? null, job,
    startedAt: Date.now(), endedAt: null, outcome: null, error: null, usage: null, ...more,
  };
  turns.set(turn.id, turn);
  emit(agent.companyId, { type: "turn.updated", turn }, turn.startedAt);
}

const usage = (estimatedUsd: number) => ({ inputTokens: 4_000, outputTokens: 9_000, cacheReadTokens: 310_000, cacheWriteTokens: 42_000, estimatedUsd });

function startTurn(agent: Agent, card: Card | null, task: Task | null) {
  if (agent.role === "janitor") return;
  const job = {
    pm: "pm.review",
    architect: "architect.design",
    senior_dev: "dev.work",
    junior_dev: "dev.work",
    qa: "qa.test",
    reviewer: "reviewer.review",
    infosec: "infosec.check",
    uiux: card?.column === "design" ? "uiux.mockup" : "dev.work",
    muse: "chat",
    coach: "coaching",
  }[agent.role];
  addTurn(agent, card, task, job === "dev.work" && task?.summary ? "dev.fix" : job);
}

function endTurn(agent: Agent) {
  const turn = [...turns.values()].findLast((t) => t.agentId === agent.id && t.endedAt === null);
  if (!turn) return;
  const seconds = (Date.now() - turn.startedAt) / 1000;
  Object.assign(turn, { endedAt: Date.now(), outcome: "completed", usage: usage(seconds * speed * 0.03) });
  emit(agent.companyId, { type: "turn.updated", turn });
}

// ---- The script ------------------------------------------------------------

const answers = new Map<string, () => void>();
const decisions = new Map<string, (choice: "approve" | string) => void>();

/** Waits, and keeps waiting while the company is paused or plan limits hold work back. */
async function wait(card: Card, seconds: number) {
  await Bun.sleep((seconds * 1000) / speed);
  while (companies.get(card.companyId)?.paused || status.usagePause) await Bun.sleep(300);
  if (card.column === "cancelled") throw new Refused("cancelled");
  spent.set(card.companyId, (spent.get(card.companyId) ?? 0) + seconds * 0.013);
}

async function playCard(card: Card) {
  const [pm, dev] = [team(card.companyId, "pm"), team(card.companyId, "senior_dev")];
  setCard(card, { column: "pm_review" });
  act(pm, "reading", "Reading README.md", card);
  await wait(card, 5);
  act(pm, "talking", "Asking you a question", card);
  await wait(card, 2);
  const question = say(card, {
    from: pm.id, to: "user", kind: "question", bubble: "One quick thing before I pass this on…",
    body: "Two ways to read this card:\n\n1. Change it **for everyone** straight away.\n2. Add a switch, **off by default**.\n\nWhich would you like? I lean towards 2, since nobody gets a surprise.",
  });
  act(pm, "waiting", "Waiting for your answer", card);
  setCard(card, { needsYou: { reason: "question", text: `${pm.name} asks: change it for everyone, or add a switch that's off by default?`, messageId: question.id } });
  await new Promise<void>((done) => answers.set(question.id, done));

  act(pm, "typing", "Passing the card on", card);
  await wait(card, 3);
  const task: Task = {
    id: card.id, companyId: card.companyId, cardId: card.id, number: 1, title: card.title, description: "", assigneeId: dev.id,
    status: "in_progress", summary: null, verdicts: [], createdAt: Date.now(), updatedAt: Date.now(),
  };
  tasks.set(task.id, task);
  setCard(card, { requirements: NOTE, branch: `compainy/card-${card.number}`, column: "in_progress" });
  setTask(task, {});
  say(card, { from: pm.id, to: dev.id, taskId: task.id, kind: "handoff", body: NOTE, bubble: "All yours! I kept it short." });
  act(pm, "idle");

  let summary = SUMMARY;
  for (let round = 1; ; round++) {
    act(dev, "reading", "Reading src/settings.ts", card, task);
    await wait(card, 3);
    act(dev, "typing", "Editing src/settings.ts", card, task);
    await wait(card, 6);
    act(dev, "running", "Running bun test", card, task);
    await wait(card, 3);
    act(dev, "idle");
    setTask(task, { status: "qa", summary, pictures: FINISHED });
    setCard(card, { column: "qa" });
    say(card, { from: dev.id, to: team(card.companyId, "qa").id, taskId: task.id, kind: "handoff", body: summary, bubble: round === 1 ? "Works on my machine!" : "Okay, *now* it works." });
    const checkers = (["reviewer", "qa", "infosec"] as const).flatMap((role) => (team(card.companyId, role) as Agent | undefined) ?? []);
    await Promise.all(checkers.map((checker, i) => check(checker, round, 5 + i * 3)));
    if (round === 1) {
      setTask(task, { status: "changes_requested" });
      setCard(card, { column: "in_progress" });
      continue;
    }
    setTask(task, { status: "merged" });
    const report = `${summary}\n\n## How it was checked\n\n${checkers.map(({ name }) => name).join(" and ")} checked it, in ${round} rounds.`;
    setCard(card, { report, column: "approval", needsYou: { reason: "approval", text: "The work is finished. Approve it, or ask for changes.", messageId: null } });
    const choice = await new Promise<string>((done) => decisions.set(card.id, done));
    if (choice === "approve") break;
    setCard(card, { column: "in_progress", needsYou: null });
    setTask(task, { status: "changes_requested" });
    say(card, { from: "user", to: dev.id, kind: "chat", body: choice });
    summary = `${SUMMARY}\n\nThe changes you asked for are in it too.`;
  }
  setCard(card, { column: "done", needsYou: null });

  /** In the first round, the Code Reviewer and QA each find something. */
  async function check(checker: Agent, round: number, seconds: number) {
    act(checker, checker.role === "qa" ? "running" : "reading", checker.role === "qa" ? "Running bun test" : "Reading the changes", card, task);
    await wait(card, seconds);
    if (checker.away) return;
    const role = checker.role as Verdict["role"];
    const findings = round === 1 && role !== "infosec" ? [role === "qa" ? FOUND.qa : FOUND.reviewer] : [];
    const verdict: Verdict = { round, role, agentId: checker.id, findings, looked: "Every changed file, and the settings page with the keyboard and the mouse.", unchecked: role === "qa" ? "A screen reader: there is none here." : null, at: Date.now() };
    setTask(task, { verdicts: [...(task.verdicts ?? []), verdict] });
    const body = findings.map(({ what, where, how, instead }) => `**${where}**\n\n${what}\n\n**How they know:** ${how}\n\n**Instead:** ${instead}`).join("\n\n") || "**Nothing found.**";
    say(card, { from: checker.id, to: findings.length ? dev.id : pm.id, taskId: task.id, kind: "report", body, bubble: findings.length ? "Found one! Sorry. Not sorry." : "I tried to break it. It won." });
    act(checker, "idle");
  }
}

const busy = new Set<string>();
async function runInbox(companyId: string) {
  if (busy.has(companyId)) return;
  busy.add(companyId);
  for (;;) {
    const next = [...cards.values()].find((c) => c.companyId === companyId && c.column === "inbox");
    if (!next) break;
    await wait(next, 2).then(() => playCard(next)).catch(() => {});
  }
  busy.delete(companyId);
}

// ---- Documents -------------------------------------------------------------

const NOTE = "The owner wants a switch that's **off by default**, so nobody gets a surprise.";

const SUMMARY = `There's a new switch on the settings page. It's **off** until someone turns it on, and the choice is remembered.

The setting is per browser. Sharing it between devices would be a new card.`;

/** What the first round finds. */
const FOUND: Record<"reviewer" | "qa", Finding> = {
  reviewer: { what: "The page reads the setting on its own, so an old settings file breaks it.", where: "src/page.tsx:41", how: "`loadSettings` has the default for a missing field, and the page doesn't call it.", instead: "Use `loadSettings`, which already does this." },
  qa: { what: "The switch can't be reached with the keyboard.", where: "The settings page", how: "I pressed Tab from the top to the bottom, and the focus skipped it.", instead: "Tab reaches it, and Space turns it on and off." },
};

/** About as long as a finding gets. */
const LONG_FINDING: Finding = {
  where: "`src/import/spreadsheet.ts:118`, and every other place that turns a row into a plant",
  what: `A plant loses its watering dates when the spreadsheet comes from a computer that writes the day first.

${["04/03/2026", "11/12/2026", "31/12/2026"].map((date) => `- \`${date}\` is read with \`new Date(text)\`, which takes the first number for the month. The plant then asks for water on the wrong day, or never, and nobody is told that anything went wrong.`).join("\n")}

\`\`\`ts
const watered = new Date(row[headings.indexOf("Last watered")] ?? row[headings.indexOf("Watered")] ?? row.at(-1));
\`\`\`

It goes wrong for everybody outside the United States, and quietly: the first two dates are valid either way, so the import says "**3 plants added**" and looks fine. Whoever trusts it waters too late.`,
  how: "I imported `samples/dutch.csv` with the time zone and the language of the browser set to the Netherlands, then opened each plant and compared its date with the file. Two of three were wrong, and the third had none.",
  instead: "Ask once per file which of the two it is, with the first date that can only be read in one way as the suggestion. Then read the parts yourself instead of leaving it to `new Date`.",
};
const BUTTON: Finding = { what: "The **Import** button is 28 pixels high, so it's easy to miss with a thumb.", where: "The import page, on a phone", how: "I measured it at 390 pixels wide.", instead: "At least 44 pixels, like the other buttons." };

const REQUIREMENTS = `## Goal

Let people choose, and surprise nobody.

## Requirements

1. A switch on the settings page, **off by default**.
2. The choice is remembered between visits.
3. It works with the keyboard and a screen reader.

## Not included

- Choosing a different setting per device.`;

/** As long as an idea gets. */
const HOLIDAY_LIST = `Before a holiday, people write a note for whoever waters their plants, and they always forget one. The app knows all of it already, so it could write that note.

## What you'd see

You pick the days you're away and press **Print**. Out comes one page:

1. A line for every day, with the plants that need water then.
2. How much each one gets, in cups, because nobody has a measuring jug in a strange kitchen.
3. A small drawing of the room, with a number where each plant stands.
4. Your phone number at the bottom, if you want it there.

Days on which nothing has to be done are left out, so the page stays short:

\`\`\`
Mon 3 Aug   Fern (1 cup), Basil (half a cup)
Thu 6 Aug   Fern (1 cup), Monstera (2 cups), all the cacti on the windowsill in the study (a sip)
Sun 9 Aug   Basil (half a cup)
\`\`\`

## Why it fits

- It works without an account or a link, which you didn't want.
- The dates come from \`nextWatering()\` in \`src/plants.ts\`, so there is nothing new to work out.
- People who water for a friend see the app's name on paper, and may want it for their own plants.

## What I'm not sure about

- **The drawing** is the most work. The first card could leave it out and list the plants by room.
- A plant that you water "when it feels dry" has no date. The page could say to touch the soil on the first and the last day.
- Two weeks fit on one page with up to about 20 plants. With more, it needs a second one.`;

const DESIGN = `## Approach

Keep the choice next to the other settings in \`src/settings.ts\`, and read it in one place.

| Part | Change |
|---|---|
| \`src/settings.ts\` | New \`eveningMode\` field, \`false\` when missing |
| \`src/page.tsx\` | A switch bound to the field |

\`\`\`ts
export const loadSettings = (raw: unknown) => ({ ...defaults, ...parse(raw) });
\`\`\`

Old settings files have no such field, so the default covers them.`;

const REPORT = `## What you get

A new switch on the settings page. It's **off** until someone turns it on, and the choice is remembered.

## How it was checked

- 14 tests pass, 5 of them new.
- Juno found that the switch couldn't be reached with the keyboard. Wick fixed it.

## Worth knowing

The setting is per browser. Sharing it between devices would be a new card.`;

const REPRODUCTION = `**Reproduced.**

1. Start the release build and open \`samples/mariana.lantern\`
2. Wait until the first tile shows

It took 47 seconds, and memory went up to 9.2 GB:

\`\`\`
tile_streamer: loaded 4096 of 4096 tiles at level 0 in 46.8 s
peak resident set: 9213 MB
\`\`\`

The small samples open in under a second, so it depends on the number of tiles. All of them are loaded before anything is drawn.`;

const SECURITY = `**Safe to merge.** The setting never leaves the browser, and what is read back is checked before it's used.

- No new dependencies
- No secrets in the code`;

const PATCH = `diff --git a/src/settings.ts b/src/settings.ts
index 3b1c2aa..9f04e1d 100644
--- a/src/settings.ts
+++ b/src/settings.ts
@@ -1,9 +1,11 @@
 export interface Settings {
   language: string;
+  eveningMode: boolean;
 }
 
-const defaults: Settings = { language: "en" };
+const defaults: Settings = { language: "en", eveningMode: false };
 
 export function loadSettings(raw: unknown): Settings {
-  return raw as Settings;
+  return { ...defaults, ...parse(raw) };
 }
diff --git a/src/settings.test.ts b/src/settings.test.ts
new file mode 100644
--- /dev/null
+++ b/src/settings.test.ts
@@ -0,0 +1,5 @@
+import { expect, test } from "bun:test";
+
+test("old settings files still load", () => {
+  expect(loadSettings({ language: "nl" }).eveningMode).toBe(false);
+});
`;

// ---- What the Janitor finds -------------------------------------------------

/** `why`: it has to stay although it's on the list. */
const leftovers = new Map<string, (Leftover & { why?: string })[]>();
const cleanings = new Map<string, Cleaning["last"]>();

function addLeftovers(company: Company) {
  const left = (path: string, gb: number, days: number, why?: string) => ({ path, bytes: gb * 1e9, changedAt: minutesAgo(days * 1440 + 30), why });
  company.settings.cleaning = [
    { path: "target/debug", keep: 0, days: 0, overGb: 20 },
    { path: "target/content/*", keep: 2, days: 7, overGb: null },
    { path: "node_modules/.cache", keep: 0, days: 30, overGb: null },
  ];
  cleanings.set(company.id, { at: minutesAgo(26 * 60), bytes: 6.4e9 });
  leftovers.set(company.id, [
    left("target/debug", 23.6, 0),
    left("target/content/pocket-garden-sample-with-a-very-long-name-2026-11-02T04-00-00-seaweed-and-lanternfish", 1.42, 42),
    left("target/content/2026-11-20", 0.32, 24),
    left("target/content/2026-12-12", 0.4, 2),
    left("target/content/2026-12-13", 0.4, 1),
    left("node_modules/.cache", 0.21, 61, "Git tracks a file in it, node_modules/.cache/keep.json, so it stays."),
    left("tools/old-exporter/dist/bundles", 3.1, 88),
  ]);
}

function cleaningOf(company: Company): Cleaning {
  const all = leftovers.get(company.id) ?? [];
  const [going, staying] = [new Set<Leftover>(), [] as Cleaning["staying"]];
  const listed = new Set<Leftover>();
  for (const { path, keep, days, overGb } of company.settings.cleaning ?? []) {
    const matching = all.filter((item) => new Bun.Glob(path).match(item.path)).sort((a, b) => b.changedAt - a.changedAt);
    matching.forEach((item) => listed.add(item));
    if (overGb !== null && all.reduce((sum, { bytes }) => sum + bytes, 0) < overGb * 1e9) continue;
    for (const item of matching.slice(keep)) if (item.changedAt <= minutesAgo(days * 1440)) item.why ? staying.push({ ...item, why: item.why }) : going.add(item);
  }
  const busy = of(cards, company).find(({ column }) => column === "in_progress" || column === "qa");
  return {
    going: [...going], staying, found: all.filter((item) => !listed.has(item)),
    blocked: busy ? `Card ${busy.number} is in progress, so cleaning has to wait.` : null, last: cleanings.get(company.id) ?? null,
  };
}

async function playJanitor(company: Company): Promise<Cleaning> {
  const janitor = team(company.id, "janitor") as Agent | undefined;
  if (!janitor) throw new Refused("Nobody is hired to clean. Hire a Janitor first.", 409);
  const { going, blocked } = cleaningOf(company);
  if (blocked) throw new Refused(blocked, 409);
  act(janitor, "running", "Throwing away old builds");
  await Bun.sleep(5000 / speed);
  leftovers.set(company.id, leftovers.get(company.id)?.filter(({ path }) => !going.some((item) => item.path === path)) ?? []);
  const bytes = going.reduce((sum, item) => sum + item.bytes, 0);
  cleanings.set(company.id, { at: Date.now(), bytes });
  act(janitor, "idle");
  if (going.length) {
    const body = `I threw away ${(bytes / 1e9).toFixed(1)} GB:\n\n${going.map(({ path }) => `- \`${path}\``).join("\n")}`;
    tell(company.id, { from: janitor.id, to: "user", kind: "report", body, bubble: `All swept! ${(bytes / 1e9).toFixed(1)} GB lighter.` });
  }
  return cleaningOf(company);
}

// ---- Start state -----------------------------------------------------------

if (process.env.MOCK !== "empty") {
  const garden = addCompany("Pocket Garden", "~/code/pocket-garden");
  decorate(garden, { decorating: null, theme: guild });
  spent.set(garden.id, 3.18);
  const watered = addCard(garden.id, "Show when a plant was last watered", "Under the plant's name, small.", { column: "done", report: REPORT, requirements: REQUIREMENTS, design: DESIGN, createdAt: minutesAgo(1500), updatedAt: minutesAgo(1300) });
  const failed = addCard(garden.id, "Import plants from a spreadsheet", "People keep lists in spreadsheets. Let them drop one in.", {
    column: "pm_review", createdAt: minutesAgo(90), updatedAt: minutesAgo(40),
    needsYou: { reason: "failed", text: "Mabel couldn't finish looking at the card: Claude stopped responding twice. Nothing is lost.", messageId: null },
  });
  say(failed, { from: "user", to: team(garden.id, "pm").id, kind: "chat", body: "CSV is enough, no need for Excel files.", createdAt: minutesAgo(80) });
  const look = addCard(garden.id, "A page for each plant", "Everything about one plant in one place, with a photo.", { column: "design", requirements: REQUIREMENTS, createdAt: minutesAgo(70) });
  const mockup = say(look, { from: team(garden.id, "uiux").id, to: "user", kind: "question", body: MOCKUP, pictures: AGREED, bubble: "I drew you something!", createdAt: minutesAgo(20) });
  setCard(look, { needsYou: { reason: "question", text: "Linnea shows you a mock-up. Is this what you had in mind?", messageId: mockup.id } });
  answers.set(mockup.id, () => setCard(look, { mockup: { text: MOCKUP, pictures: AGREED } }));
  addCard(garden.id, "Gentler colours in the evening", "The app is too bright at night. Make it easier on the eyes after sunset.");
  addCard(garden.id, "Let me undo deleting a plant", "I deleted my fern by accident. An undo for a few seconds would have saved it.");
  // Two are from before there were summaries.
  addIdea(garden.id, "Show when a plant was last watered", undefined, "You keep the date already, but nobody can see it.", 98, { status: "card", cardId: watered.id });
  addIdea(garden.id, "Share a garden", "Send friends a link, so they can water your plants while you're away.", "Every garden gets a link that opens it without an account. Whoever has it sees what is thirsty and can tick it off.\n\nPeople ask each other for this anyway.", 74, { status: "passed", reason: "I don't want accounts or links. It should stay on one device." });
  addIdea(garden.id, "Watering badges", "Earn a small leaf for every week without a dry plant.", "The leaves collect on a branch at the top of the list, and a full branch starts a new one. Nothing is lost after a bad week.", 73, { status: "passed" });
  addIdea(garden.id, "Plant birthdays", "See how long each plant has been with you, with a little party once a year.", "You already enter the day you got a plant. On that day, its picture wears a paper hat.", 72, { status: "passed", reason: "Cute, but not now." });
  addIdea(garden.id, "Weather in the corner", "See today's weather next to your plants.", "A small sun or cloud in the corner of the list, from the same place as the frost data.", 71, { status: "passed", reason: "My phone shows that already." });
  addIdea(garden.id, "A plant of the day", undefined, "Open with one plant that needs you today, instead of the whole list. Most days that's **all you need to see**, and the list is one tap away.\n\nIt would be the one that has waited longest for water.", 50);
  addIdea(garden.id, "Frost warning", "Hear the evening before a frost which plants should come inside.", "One message at six in the evening, and only when it will freeze.\n\n- The app already knows which plants are on the balcony.\n- It would be the first reason to open it in winter.", 49);
  addIdea(garden.id, "Holiday list", "Print one page that tells whoever looks after your plants what to do, day by day.", HOLIDAY_LIST, 48);
  addIdea(garden.id, "Leaf doctor", "Tap what a sick leaf looks like, and find out what your plant is missing.", "Six drawings of leaves: yellow, brown at the tip, spotted, curled, pale and drooping. Each leads to the two most likely reasons and what to do.\n\nI'm not sure that six are enough.", 26);
  addIdea(garden.id, "Repotting reminder", "Find out in spring which plants have outgrown their pot.", "Most plants want a bigger pot every two years. The app would ask once in March, for all of them together, and you tick the ones you did.", 25);
  addIdea(garden.id, "Water by room", "See thirsty plants room by room, so you walk through your home only once.", "The list is sorted by name today, so people go back and forth. Every plant gets a room, and the rooms come in the order you drag them into.", 3);
  addIdea(garden.id, "Before and after", "Slide between a plant's first photo and its newest to see how it has grown.", "It shows up on a plant's page once there are two photos a month apart.", 2);
  addIdea(garden.id, "One way to write dates", "Dates were a day off three times. One shared way to write them stops that.", "QA sent work back three times in two weeks because a date was a day off: on cards 1 and 3, and in the reminder. Each time somebody turned a date into text by hand, in their own time zone.\n\nPut the one right way into `src/dates.ts`, and add a lint rule that refuses `toISOString().slice` anywhere else and says to use it. That would have caught all three.", 1, { by: "coach" });
  tell(garden.id, { from: team(garden.id, "coach").id, to: "user", kind: "report", createdAt: minutesAgo(60), bubble: "Good hustle this week, everybody!", body: "**4 of 9 cards** were sent back this week, after 5 of 8 the week before. With so few, that can still be chance. Three of the four were about dates, so I pinned a suggestion to the board." });
  addLeftovers(garden);
  tell(garden.id, { from: team(garden.id, "janitor").id, to: "user", kind: "report", createdAt: minutesAgo(26 * 60), bubble: "All swept! 6.4 GB lighter.", body: "I threw away 6.4 GB:\n\n- `target/debug`\n- `target/content/2026-10-19`\n\nI also found `tools/old-exporter/dist/bundles`, 3.1 GB. It isn't on your list, so I left it alone." });
  const tools = addCompany("Tiny Tools", "~/code/tiny-tools");
  for (const agent of [...agents.values()]) if (agent.companyId === tools.id && OPTIONAL_ROLES.some((role) => role === agent.role)) agents.delete(agent.id);
  addIdea(tools.id, "A dark terminal theme", undefined, "Half of the people who use it have a dark terminal, and the grey is hard to read there.", 400);
  addBigCompany();
  setTimeout(() => runInbox(garden.id), 1500 / speed);
}

/** Cards that stand still at each step of the checking. */
function addChecked(company: Company) {
  const who = (role: Role) => team(company.id, role).id;
  const looked = (round: number, role: Role, findings: Finding[], unchecked: string | null, more: Partial<Verdict> = {}): Verdict =>
    ({ round, role, agentId: who(role), findings, unchecked, looked: "- Every changed file\n- `bun test`: 212 passed\n- The page at 390 and 1440 pixels, with the mouse and the keyboard", at: minutesAgo(60 - round * 10), ...more });
  const add = (title: string, column: Card["column"], verdicts: Verdict[], more: Partial<Card> = {}, status: Task["status"] = "merged") => {
    const card = addCard(company.id, title, "", { column, branch: "compainy/card", createdAt: minutesAgo(200), updatedAt: minutesAgo(20), ...more });
    const task: Task = { id: card.id, companyId: company.id, cardId: card.id, number: 1, title, description: "", assigneeId: who("senior_dev"), status, summary: SUMMARY, pictures: FINISHED, verdicts, createdAt: card.createdAt, updatedAt: card.updatedAt };
    tasks.set(task.id, task);
    emit(company.id, { type: "task.updated", task });
    return card;
  };
  const approval = (text: string): Partial<Card> => ({ needsYou: { reason: "approval", text, messageId: null } });
  const phone = "A real phone. I used a window of the same size, which can't show whether the keyboard covers the list.";
  const first = [looked(1, "reviewer", [LONG_FINDING, FOUND.reviewer], null), looked(1, "qa", [BUTTON, FOUND.qa, LONG_FINDING], phone)];
  act(team(company.id, "infosec"), "reading", "Reading src/import/spreadsheet.ts", add("Import plants from a photo of a list", "qa", first, {}, "qa"));
  add("Sort plants by thirst", "approval", [...first, looked(2, "reviewer", [], null), looked(2, "qa", [LONG_FINDING], phone), looked(3, "qa", [BUTTON], phone)], {
    report: `${SUMMARY}\n\n## How it was checked\n\nOdile (Code Reviewer) and Juno (QA) checked it, in 3 rounds.\n\n**Juno (QA)** couldn't check:\n\n${phone}\n\n## Still open\n\n### 1. **${BUTTON.where}**\n\n${BUTTON.what}`,
    ...approval("One thing that was found is still open. The report says what. Approve the card as it is, or ask for changes."),
  });
  add("Remember which list was open", "approval", [looked(1, "reviewer", [FOUND.reviewer], null), looked(1, "qa", [], null), looked(2, "reviewer", [], null), looked(3, "reviewer", [], null, { onlyMerge: true })], {
    report: `${SUMMARY}\n\n## How it was checked\n\nOdile (Code Reviewer) and Juno (QA) checked it, in 2 rounds. It conflicted with newer work after that, and Odile (Code Reviewer) checked how that was sorted out.`,
    ...approval("The work is finished. Approve it, or ask for changes."),
  });
}

/** A finished card in a large workspace, and somebody busy enough to send an event every second. */
function addBigCompany() {
  const company = addCompany(BIG_NAME, BIG_PATH, "develop");
  decorate(company, { decorating: null, theme: greenhouse });
  company.settings.copyPaths = ["target"];
  addLeftovers(company);
  const [pm, architect, senior, junior, qa, reviewer, infosec, uiux, muse] = TEAM.map(([role]) => hire(company.id, role)) as [Agent, Agent, Agent, Agent, Agent, Agent, Agent, Agent, Agent];
  for (const agent of [architect, junior, muse]) letGo(agent);
  const card = addCard(company.id, BIG_TITLE, "Opening the Mariana sample takes most of a minute and my laptop starts swapping. I'd like it to open right away and fill in the detail as I move.", {
    column: "approval", requirements: BIG_REQUIREMENTS, design: BIG_DESIGN, report: BIG_REPORT, security: SECURITY, reproduction: REPRODUCTION, mockup: { text: MOCKUP, pictures: AGREED }, branch: "compainy/card-1", createdAt: minutesAgo(600),
    needsYou: { reason: "approval", text: "The work is finished. Approve it, or ask for changes.", messageId: null },
  });
  const done = (agent: Agent, task: Task | null, job: string, start: number, minutes: number, usd: number, more: Partial<Turn> = {}) =>
    addTurn(agent, card, task, job, { startedAt: minutesAgo(start), endedAt: minutesAgo(start - minutes), outcome: "completed", usage: usage(usd), ...more });
  done(pm, null, "pm.review", 595, 6, 0.41);
  say(card, { from: pm.id, to: architect.id, kind: "handoff", body: BIG_REQUIREMENTS, bubble: "It's a long one. Tea first.", createdAt: minutesAgo(589) });
  done(uiux, null, "uiux.mockup", 592, 3, 0.52);
  done(architect, null, "architect.design", 588, 14, 2.87);
  say(card, { from: architect.id, to: pm.id, kind: "handoff", body: BIG_DESIGN, createdAt: minutesAgo(574) });
  BIG_TASKS.forEach((title, i) => {
    const dev = i === 5 ? uiux : i % 3 === 2 ? junior : senior;
    const start = 570 - i * 60;
    const report = `**Passed.**\n\n${BIG_ACCEPTANCE.map((line) => `- [x] ${line}`).join("\n")}`;
    const task: Task = {
      id: crypto.randomUUID(), companyId: company.id, cardId: card.id, number: i + 1, title, acceptance: BIG_ACCEPTANCE, assigneeId: dev.id,
      description: "Follow the design. Keep the public functions working for existing callers, and don't add a dependency without asking.\n\nStart with `crates/lanternfish_stream/src/streaming/tile_streamer.rs`.",
      status: "merged", branch: `compainy/card-1-task-${i + 1}`, qaFailures: i === 3 ? 1 : 0,
      summary: "Done as designed. `cargo test --workspace --all-features` passes locally.", qaReport: report, review: "**Approved.** It follows the design and adds nothing to it.", reviewRounds: i === 5 ? 1 : 0, pictures: i === 5 ? FINISHED : [], createdAt: minutesAgo(574), updatedAt: minutesAgo(start - 50),
    };
    tasks.set(task.id, task);
    emit(company.id, { type: "task.updated", task });
    if (i === 1) done(dev, task, "dev.work", start, 11, 0.9, { outcome: "rate_limited" });
    done(dev, task, "dev.work", start - 12, 18, 1.2 + i * 0.37);
    if (i === 3) done(dev, task, "dev.fix", start - 32, 7, 0.66);
    done(reviewer, task, "reviewer.review", start - 31, 5, 0.44);
    done(qa, task, "qa.test", start - 40, 9, 0.38, i === 5 ? { outcome: "error", error: "The connection to Claude was lost", usage: null } : {});
    say(card, { from: dev.id, to: qa.id, taskId: task.id, kind: "handoff", body: task.summary!, createdAt: minutesAgo(start - 30) });
    say(card, { from: qa.id, to: architect.id, taskId: task.id, kind: "report", body: report, createdAt: minutesAgo(start - 49) });
  });
  done(architect, null, "architect.sign_off", 60, 5, 1.1);
  done(infosec, null, "infosec.check", 55, 4, 0.71);
  done(pm, null, "pm.wrap_up", 50, 3, 0.22);
  addCard(company.id, "Explain the sample files in the README", "", {
    column: "approval", report: "The README now says what each sample shows.", branch: "compainy/card-2", createdAt: minutesAgo(45),
    needsYou: { reason: "approval", text: "The work is finished. Approve it, or ask for changes.", messageId: null },
  });
  spent.set(company.id, 21.4);
  const next = addCard(company.id, "Remember the window's position", "", { column: "in_progress" });
  addChecked(company);
  setInterval(() => act(senior, "running", `Running cargo build --workspace, crate ${(Math.floor(Date.now() / 1000) % 13) + 1} of 13`, next), 1000).unref();
}

// ---- HTTP and WebSocket ----------------------------------------------------

function find<T>(map: Map<string, T>, id: string | undefined, what: string): T {
  const found = id === undefined ? undefined : map.get(id);
  if (!found) throw new Refused(`That ${what} doesn't exist.`, 404);
  return found;
}
const of = <T extends { companyId: string }>(map: Map<string, T>, company: Company) => [...map.values()].filter((x) => x.companyId === company.id);

async function api(request: Request, url: URL): Promise<unknown> {
  const [kind, id, action] = url.pathname.split("/").slice(2);
  const route = `${request.method} ${kind}${id ? "/:id" : ""}${action ? `/${action}` : ""}`;
  const body = async <T>() => (await request.json()) as T;
  switch (route) {
    case "GET companies":
      return [...companies.values()].map((company): CompanySummary => {
        const open = of(cards, company).filter((c) => c.column !== "done" && c.column !== "cancelled");
        return { company, agents: of(agents, company), openCards: open.length, needsYou: open.filter((c) => c.needsYou).length, todayUsd: spent.get(company.id) ?? 0 };
      });
    case "POST companies": {
      const { name, repoPath, createRepo, defaultBranch } = await body<CreateCompanyRequest>();
      if (!/^(\/|~\/)/.test(repoPath)) throw new Refused("Give the whole path of the folder, starting with / or ~/.");
      if (!createRepo && /new|missing/.test(repoPath)) throw new Refused(`There's no folder at ${repoPath}. Check the path, or let compAIny create it.`);
      if (defaultBranch === "nope") throw new Refused(`There's no branch called ${defaultBranch} in that repository.`);
      const company = addCompany(name, repoPath, defaultBranch);
      if (!createRepo) void playDesigner(company);
      return company;
    }
    case "GET companies/:id": {
      const company = find(companies, id, "company");
      return {
        company, agents: of(agents, company), cards: of(cards, company), tasks: of(tasks, company), ideas: of(ideas, company), messages: of(messages, company).slice(-500),
        turns: of(turns, company).slice(-200), todayUsd: spent.get(company.id) ?? 0, lastSeq: events.length,
      } satisfies CompanySnapshot;
    }
    case "GET companies/:id/events": {
      const after = Number(url.searchParams.get("after") ?? 0);
      return events.filter((e) => e.companyId === id && e.seq > after).slice(0, Number(url.searchParams.get("limit") ?? 500));
    }
    case "PATCH companies/:id": {
      const company = find(companies, id, "company");
      const { settings, ...rest } = await body<UpdateCompanyRequest>();
      const bad = settings?.cleaning?.find(({ path }) => /^[/~]|\.\.|^src/.test(path));
      if (bad) throw new Refused(/^src/.test(bad.path) ? `Git doesn't ignore ${bad.path}, so it can't be on the list.` : `${bad.path} isn't inside the project folder.`);
      if (rest.defaultBranch && of(cards, company).some((c) => !["inbox", "done", "cancelled"].includes(c.column)))
        throw new Refused(`Cards are in progress, so the branch has to stay ${company.defaultBranch} for now. Finish or cancel them first. Nothing was changed.`, 409);
      Object.assign(company, rest, { settings: { ...company.settings, ...settings } });
      if (rest.theme !== undefined && company.decorating?.state === "failed") company.decorating = null;
      emit(company.id, { type: "company.updated", company });
      return company;
    }
    case "POST companies/:id/decorate": {
      const company = find(companies, id, "company");
      if (company.decorating && company.decorating.state !== "failed")
        throw new Refused("A designer is already working on this office. Wait until it's finished, then ask again.", 409);
      void playDesigner(company, (await body<DecorateRequest>()).wish);
      return company;
    }
    case "GET companies/:id/cleaning":
      await Bun.sleep(600 / speed);
      return cleaningOf(find(companies, id, "company"));
    case "POST companies/:id/cleaning":
      return playJanitor(find(companies, id, "company"));
    case "POST companies/:id/messages": {
      const company = find(companies, id, "company");
      const { body: text, to } = await body<TellRequest>();
      const agent = to ? find(agents, to, "agent") : team(company.id, "pm");
      const message = tell(company.id, { from: "user", to: agent.id, kind: "chat", body: text });
      setTimeout(() => {
        if (agent.role === "muse") return void tell(company.id, { from: agent.id, to: "user", kind: "answer", replyTo: message.id, body: "Oh, I like that. What if it did this by itself, the first time somebody needs it? I'll sleep on it and pin something up tomorrow.", bubble: "Hmm… what if it could fly?" });
        const card = addCard(company.id, message.body.slice(0, 60), message.body);
        tell(company.id, { from: agent.id, to: "user", kind: "answer", replyTo: message.id, body: `That's card ${card.number} now. I'll get to it next.`, bubble: "Straight onto the board!" });
        void runInbox(company.id);
      }, 3000 / speed);
      return message;
    }
    case "POST ideas/:id/pass": {
      const { reason } = await body<PassRequest>();
      return setIdea(find(ideas, id, "idea"), { status: "passed", reason: reason ?? null });
    }
    case "POST ideas/:id/card": {
      const idea = find(ideas, id, "idea");
      const card = addCard(idea.companyId, idea.title, idea.body);
      setIdea(idea, { status: "card", cardId: card.id });
      void runInbox(card.companyId);
      return card;
    }
    case "POST companies/:id/cards": {
      const company = find(companies, id, "company");
      const { title, body: text } = await body<CreateCardRequest>();
      const card = addCard(company.id, title, text);
      void runInbox(company.id);
      return card;
    }
    case "POST companies/:id/staff": {
      const company = find(companies, id, "company");
      const { role, hired } = await body<StaffRequest>();
      const agent = team(company.id, role) as Agent | undefined;
      return hired ? (agent ?? hire(company.id, role)) : letGo(agent!);
    }
    case "PATCH agents/:id": {
      const agent = Object.assign(find(agents, id, "agent"), await body<UpdateAgentRequest>());
      emit(agent.companyId, { type: "agent.updated", agent });
      return agent;
    }
    case "GET status":
      return status;
    case "GET addresses":
      return { addresses: process.env.MOCK === "empty" ? [] : ["https://mac.example.ts.net:4600"] };
    case "PATCH settings":
      Object.assign(status.settings, await body<Partial<Settings>>());
      sendStatus();
      return status;
    case "POST cards/:id/messages": {
      const card = find(cards, id, "card");
      const { to, body: text, replyTo } = await body<SendMessageRequest>();
      const message = say(card, { from: "user", to, kind: replyTo ? "answer" : "chat", body: text, replyTo: replyTo ?? null });
      if (replyTo) {
        const question = Object.assign(find(messages, replyTo, "question"), { answeredAt: Date.now() });
        emit(card.companyId, { type: "message.updated", message: question });
        setCard(card, { needsYou: null });
        answers.get(replyTo)?.();
      } else {
        const agent = find(agents, to, "agent");
        setTimeout(() => say(card, { from: to, to: "user", kind: "answer", replyTo: message.id, body: "Thanks, noted. I'll work that in.", bubble: `${agent.name} nods and writes it down.` }), 3000 / speed);
      }
      return message;
    }
    case "POST cards/:id/approve": {
      const card = find(cards, id, "card");
      if (card.column !== "approval") throw new Refused("This card isn't ready to approve.", 409);
      if (/undo/i.test(card.title) && !card.body.includes("​")) {
        card.body += "​"; // refuse once, so the error can be seen
        throw new Refused("You have uncommitted changes on main in ~/code/pocket-garden. Commit or stash them, then approve again. Nothing was merged.", 409);
      }
      if (find(companies, card.companyId, "company").settings.deployCommand) {
        setCard(card, { column: "deploying", needsYou: null });
        // The first try goes wrong, so that can be seen too.
        setTimeout(() => setCard(card, { needsYou: { reason: "failed", text: "It's merged, but deploying it didn't work. deploy.sh: Docker isn't running. Start it and try again.", messageId: null } }), 6000 / speed);
        return card;
      }
      setCard(card, { column: "done", needsYou: null });
      decisions.get(card.id)?.("approve");
      return card;
    }
    case "POST cards/:id/request-changes": {
      const card = find(cards, id, "card");
      decisions.get(card.id)?.((await body<RequestChangesRequest>()).body);
      return card;
    }
    case "POST cards/:id/retry": {
      const card = find(cards, id, "card");
      if (card.column !== "deploying") return setCard(card, { needsYou: null, column: "inbox" });
      setTimeout(() => setCard(card, { column: "done", deployed: true }), 6000 / speed);
      return setCard(card, { needsYou: null });
    }
    case "POST cards/:id/cancel": {
      const card = setCard(find(cards, id, "card"), { column: "cancelled", needsYou: null });
      for (const agent of of(agents, find(companies, card.companyId, "company"))) if (agent.activity.cardId === card.id) act(agent, "idle");
      return card;
    }
    case "GET cards/:id/diff": {
      const card = find(cards, id, "card");
      const patch = card.title === BIG_TITLE ? BIG_PATCH : card.branch ? PATCH : "";
      return { patch, truncated: false } satisfies CardDiff;
    }
    default:
      throw new Refused("There's nothing here.", 404);
  }
}

const server = Bun.serve<{ companyId: string | null }>({
  hostname: "127.0.0.1",
  port: Number(process.env.PORT ?? 4601),
  routes: {
    "/api/*": async (request: Request) => {
      try {
        return Response.json(await api(request, new URL(request.url)));
      } catch (error) {
        if (error instanceof Refused) return Response.json({ error: error.message }, { status: error.status });
        console.error(error);
        return Response.json({ error: "The mock server broke. See its log." }, { status: 500 });
      }
    },
    "/api/pictures/:id": (request: Bun.BunRequest<"/api/pictures/:id">) => {
      const file = draw(request.params.id);
      return file ? new Response(file, { headers: { "content-type": "image/png" } }) : Response.json({ error: "That picture doesn't exist." }, { status: 404 });
    },
    "/ws": (request: Request, server: Bun.Server<{ companyId: string | null }>) => (server.upgrade(request, { data: { companyId: null }, headers: { "sec-websocket-protocol": SOCKET_PROTOCOL } }) ? undefined : new Response("Expected a WebSocket", { status: 400 })),
    "/*": page,
  },
  websocket: {
    open: (socket) => void sockets.add(socket),
    close: (socket) => void sockets.delete(socket),
    message(socket, text) {
      const { companyId, after } = JSON.parse(String(text)) as ClientMessage;
      if (after > events.length || !companies.has(companyId)) return send(socket, { type: "error", error: "Start again from a new snapshot." });
      socket.data.companyId = companyId;
      for (const event of events) if (event.companyId === companyId && event.seq > after) send(socket, { type: "event", event });
    },
  },
});
console.log(`Mock compAIny: ${server.url}`);
