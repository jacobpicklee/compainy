// Made-up companies with made-up work, for trying out the office.
import { useEffect, useReducer } from "react";
import type { ActivityState, Column, Role } from "../../../shared/types.ts";

export interface Person { role: Role; name: string; seed: number; state: ActivityState; doing: string; about: string }
export interface Note { n: number; title: string; column: Column; colour: string; want: string; plan?: string[]; result?: string[]; check?: string; said: { who: Role | "you"; text: string }[] }
export interface Ask { who: Role; kind: "question" | "approval"; card: number; text: string; choices?: string[] }
export interface News { at: number; text: string }
export interface Beat { do: Partial<Record<Role, [ActivityState, string]>>; say?: [from: Role, to: Role, text: string] }
export interface Co {
  id: string; name: string; folder: string;
  /** One of the themes in ../themes.ts. */
  theme?: string;
  paused: boolean; used: number; limit: number;
  team: Person[]; notes: Note[]; asks: Ask[]; later: { ask: Ask; note?: Partial<Note> }[]; news: News[];
  beats: Beat[]; beat: number; handoff: { id: number; from: Role; to: Role; text: string } | null; saying: { id: number; who: Role; text: string } | null;
}

const YELLOW = "#f6d55c", PINK = "#f2a0b5", BLUE = "#9fd0ea", GREEN = "#b5d98a", PEACH = "#f5b87f", LILAC = "#cbb5ea";
export const COLOURS = [YELLOW, PINK, BLUE, GREEN, PEACH, LILAC];

const ABOUT: Record<Role, string> = {
  pm: "Warm, tidy, loves a list.", architect: "Thinks in boxes and arrows.", senior_dev: "Calm and dry.", junior_dev: "Eager, asks good questions.", qa: "Kindly suspicious.",
};
const person = (role: Role, name: string, seed: number, state: ActivityState = "idle", doing = "Free right now"): Person => ({ role, name, seed, state, doing, about: ABOUT[role] });

const minutes = (n: number) => Date.now() - n * 60_000;
const blankCo = { paused: false, limit: 25, beat: 0, handoff: null, saying: null, asks: [], later: [], beats: [] };

const GARDEN: Co = {
  ...blankCo, id: "garden", theme: "greenhouse", name: "Pocket Garden", folder: "~/Code/pocket-garden", used: 6.4,
  team: [
    person("pm", "Mabel", 0, "waiting", "Has something for you to look at"),
    person("architect", "Anselm", 1, "waiting", "Waiting for your answer"),
    person("senior_dev", "Petra", 2, "typing", "Building the watering calendar"),
    person("junior_dev", "Wick", 3, "reading", "Reading up on dates and time zones"),
    person("qa", "Juno", 4),
  ],
  notes: [
    { n: 9, title: "Add a map of the garden", column: "inbox", colour: LILAC, want: "A little map where I can drag my plants to where they really stand.", said: [] },
    { n: 8, title: "Share a plant with a friend", column: "design", colour: BLUE, want: "I want to send a friend a link to one plant, so they can water it while I'm away.", plan: ["Make a private link for one plant", "Show the plant and its watering days", "Let the friend tick off a watering"], said: [{ who: "architect", text: "Small card, one big question. I'm asking before I draw." }] },
    { n: 7, title: "Watering calendar", column: "in_progress", colour: YELLOW, want: "Show me the whole month, with a drop on the days something needs water.", plan: ["A month with a drop per plant", "Tap a day to see which plants", "Skip days when it rained"], said: [{ who: "architect", text: "Three pieces. Petra takes the month, Wick takes the rain." }, { who: "junior_dev", text: "Time zones are weird. I love it." }] },
    { n: 5, title: "Remind me in the morning", column: "approval", colour: PINK, want: "Remind me at breakfast, not at midnight.", plan: ["Pick a time for reminders", "Keep to it when the clocks change"], result: ["You can now pick the time for your reminders. It starts at 8:00.", "When the clocks change, reminders stay at the time you picked.", "Several plants on one day come in one reminder."], check: "Juno tried 14 things. All of them work.", said: [{ who: "qa", text: "I moved the clocks back and forth all afternoon. It holds." }] },
    { n: 4, title: "Photos of each plant", column: "done", colour: GREEN, want: "Let me add a photo to a plant.", result: ["Every plant can have a photo, taken or picked from your library."], said: [] },
    { n: 3, title: "Sort by who's thirsty", column: "done", colour: BLUE, want: "The thirstiest plant should be on top.", result: ["The list starts with whatever needs water first."], said: [] },
    { n: 2, title: "Plant list", column: "done", colour: YELLOW, want: "A list of my plants.", result: ["You can add, rename and remove plants."], said: [] },
  ],
  asks: [
    { who: "architect", kind: "question", card: 8, text: "When you share a plant, should your friend also be able to change its watering days? Or only tick off that they watered it?", choices: ["Only tick it off", "They can change everything"] },
    { who: "pm", kind: "approval", card: 5, text: "The morning reminders are finished, and Juno couldn't break them. Want to have a look?" },
  ],
  later: [
    { ask: { who: "junior_dev", kind: "question", card: 7, text: "If it rains a little, does that count as watering? I'd say from 5 mm.", choices: ["5 mm is fine", "Make it 10 mm", "Let me set it"] } },
    { ask: { who: "pm", kind: "approval", card: 7, text: "The watering calendar is finished. I think you'll like the little drops." }, note: { column: "approval", result: ["See a whole month, with a drop on every watering day.", "Tap a day to see which plants are thirsty.", "Rainy days are skipped."], check: "Juno tried 22 things. All of them work." } },
  ],
  news: [
    { at: minutes(4), text: "Juno passed “Remind me in the morning” after 14 checks." },
    { at: minutes(19), text: "Petra started on the watering calendar." },
    { at: minutes(41), text: "Anselm split “Watering calendar” into three pieces." },
    { at: minutes(72), text: "Wick fixed what Juno found in the reminders." },
    { at: minutes(130), text: "“Photos of each plant” is finished and merged." },
  ],
  beats: [
    { do: { senior_dev: ["running", "Running the tests"], junior_dev: ["typing", "Writing the rain check"] } },
    { do: { senior_dev: ["talking", "Talking to Juno"], qa: ["reading", "Reading Petra's work"] }, say: ["senior_dev", "qa", "The month view. Please be gentle."] },
    { do: { qa: ["running", "Trying out the month view"], senior_dev: ["idle", "Having a break"] } },
    { do: { qa: ["running", "Trying a leap year"], junior_dev: ["running", "Running the tests"] } },
    { do: { qa: ["talking", "Talking to Petra"], senior_dev: ["reading", "Reading Juno's findings"] }, say: ["qa", "senior_dev", "February has 30 days. Bold."] },
    { do: { senior_dev: ["typing", "Fixing February"], qa: ["idle", "Having a break"] } },
    { do: { junior_dev: ["talking", "Asking Petra"] }, say: ["junior_dev", "senior_dev", "Is this how you'd do it?"] },
    { do: { senior_dev: ["thinking", "Thinking it over"], junior_dev: ["typing", "Writing the rain check"] } },
    { do: { senior_dev: ["typing", "Building the watering calendar"], qa: ["reading", "Reading Wick's work"] } },
  ],
};

const TOOLS: Co = {
  ...blankCo, id: "tools", name: "Tiny Tools", folder: "~/Code/tiny-tools", used: 2.1,
  team: [
    person("pm", "Odile", 5),
    person("architect", "Bram", 8, "thinking", "Planning the unit converter"),
    person("senior_dev", "Suki", 11, "typing", "Building the tip splitter"),
    person("junior_dev", "Fenn", 14),
    person("qa", "Ottoline", 9),
  ],
  notes: [
    { n: 4, title: "Unit converter", column: "design", colour: BLUE, want: "Cups to grams, miles to kilometres, that sort of thing.", plan: ["A list of units", "One box in, one box out"], said: [] },
    { n: 3, title: "Split a bill", column: "in_progress", colour: PEACH, want: "Split a restaurant bill, with a tip.", plan: ["Type the total", "Pick the tip", "Show what everybody pays"], said: [{ who: "senior_dev", text: "Rounding up. Waiters deserve it." }] },
    { n: 2, title: "Egg timer", column: "done", colour: YELLOW, want: "Soft, medium, hard.", result: ["Three buttons, three kinds of eggs, one friendly beep."], said: [] },
    { n: 1, title: "Front page", column: "done", colour: GREEN, want: "One page with all the tools.", result: ["All tools on one page, the latest one first."], said: [] },
  ],
  news: [{ at: minutes(12), text: "Suki started on “Split a bill”." }, { at: minutes(55), text: "“Egg timer” is finished and merged." }],
  beats: [
    { do: { senior_dev: ["running", "Running the tests"] } },
    { do: { architect: ["typing", "Writing the plan"], senior_dev: ["typing", "Building the tip splitter"] } },
    { do: { architect: ["talking", "Talking to Fenn"], junior_dev: ["reading", "Reading the plan"] }, say: ["architect", "junior_dev", "Two boxes. One arrow."] },
    { do: { junior_dev: ["typing", "Building the unit list"], architect: ["idle", "Having a break"] } },
    { do: { senior_dev: ["talking", "Talking to Ottoline"], qa: ["reading", "Reading Suki's work"] }, say: ["senior_dev", "qa", "It splits. Try to stop it."] },
    { do: { qa: ["running", "Splitting a bill 37 ways"], senior_dev: ["idle", "Having a break"] } },
    { do: { architect: ["thinking", "Planning what's next"], qa: ["idle", "Having a break"], senior_dev: ["typing", "Tidying up"] } },
  ],
};

const MARKET: Co = {
  ...blankCo, id: "market", theme: "market", name: "Night Market", folder: "~/Code/night-market", used: 11.8,
  team: [
    person("pm", "Wren", 17, "talking", "Talking to Cato"),
    person("architect", "Cato", 20, "reading", "Reading the requirements"),
    person("senior_dev", "Ivo", 23),
    person("junior_dev", "Pip", 26, "waiting", "Waiting for your answer"),
    person("qa", "Maud", 29, "running", "Walking through the checkout"),
  ],
  notes: [
    { n: 6, title: "Favourite stalls", column: "pm_review", colour: PINK, want: "Let people save the stalls they like.", said: [] },
    { n: 5, title: "Opening hours", column: "in_progress", colour: GREEN, want: "Every stall has its own opening hours.", plan: ["Hours per stall", "Show which are open now"], said: [] },
    { n: 4, title: "Pay at the stall", column: "qa", colour: YELLOW, want: "Order on the phone, pay at the stall.", plan: ["A basket", "A code to show at the stall"], said: [] },
    { n: 3, title: "Stall pages", column: "done", colour: BLUE, want: "A page for each stall.", result: ["Every stall has a page with its menu."], said: [] },
  ],
  asks: [{ who: "junior_dev", kind: "question", card: 5, text: "Some stalls stay open past midnight. Should Friday until 2:00 be shown under Friday or under Saturday?", choices: ["Under Friday", "Under Saturday"] }],
  news: [{ at: minutes(8), text: "Maud started checking “Pay at the stall”." }, { at: minutes(30), text: "Ivo handed in “Pay at the stall”." }],
  beats: [
    { do: { pm: ["idle", "Having a break"], architect: ["thinking", "Planning favourite stalls"] } },
    { do: { qa: ["talking", "Talking to Ivo"], senior_dev: ["reading", "Reading Maud's findings"] }, say: ["qa", "senior_dev", "The code is upside down."] },
    { do: { senior_dev: ["typing", "Turning the code around"], qa: ["idle", "Having a break"] } },
    { do: { senior_dev: ["running", "Running the tests"], architect: ["typing", "Writing the plan"] } },
    { do: { senior_dev: ["talking", "Talking to Maud"], qa: ["running", "Walking through the checkout"] }, say: ["senior_dev", "qa", "Right way up. Promise."] },
  ],
};

const GUILD: Co = {
  ...blankCo, id: "guild", theme: "guild", name: "Idle Guild", folder: "~/Code/idle-guild", used: 9.2,
  team: [
    person("pm", "Saffron", 6),
    person("architect", "Corvin", 13, "thinking", "Planning the auction house"),
    person("senior_dev", "Hazel", 18, "typing", "Building loot drops"),
    person("junior_dev", "Tam", 27, "waiting", "Waiting for your answer"),
    person("qa", "Briar", 12, "running", "Letting a bowman hunt all night"),
  ],
  notes: [
    { n: 6, title: "Pets for warriors", column: "inbox", colour: LILAC, want: "A little companion that picks up coins.", said: [] },
    { n: 5, title: "Auction house", column: "design", colour: BLUE, want: "Characters sell what they don't need.", plan: ["A stall per character", "Bids that run on their own", "A letter when something sells"], said: [] },
    { n: 4, title: "Restock potions", column: "in_progress", colour: PINK, want: "They should buy potions before they run out.", plan: ["Count what's left", "Walk to town", "Buy as much as fits"], said: [] },
    { n: 3, title: "Loot drops", column: "qa", colour: YELLOW, want: "Monsters drop coins and sometimes something rare.", plan: ["A table per monster"], said: [] },
    { n: 2, title: "A bowman's journal", column: "done", colour: GREEN, want: "I want to read what they did today.", result: ["Every character writes a short journal."], said: [] },
    { n: 1, title: "Hunt in the fields", column: "done", colour: PEACH, want: "They hunt on their own.", result: ["Warriors and bowmen hunt around the clock."], said: [] },
  ],
  asks: [{ who: "junior_dev", kind: "question", card: 4, text: "When a warrior has no coins left for potions, should they borrow from the guild or go hunting without?", choices: ["Borrow from the guild", "Hunt without"] }],
  news: [{ at: minutes(6), text: "Hazel handed in “Loot drops”." }, { at: minutes(48), text: "“A bowman's journal” is finished and merged." }],
  beats: [
    { do: { architect: ["typing", "Writing the plan"], senior_dev: ["running", "Running the tests"] } },
    { do: { senior_dev: ["talking", "Talking to Briar"], qa: ["reading", "Reading Hazel's work"] }, say: ["senior_dev", "qa", "One coin in a thousand is a lucky one."] },
    { do: { qa: ["running", "Hunting for the lucky coin"], senior_dev: ["idle", "Having a break"], architect: ["thinking", "Planning the auction house"] } },
    { do: { senior_dev: ["typing", "Building loot drops"] } },
  ],
};

export const NAMES = [["Iris", "Ansel", "Tove", "Robin", "Nell"], ["Poppy", "Edda", "Moss", "Lark", "Hale"]];
export const newCompany = (id: string, name: string, folder: string): Co => ({
  ...blankCo, id, name, folder, used: 0, notes: [], news: [{ at: Date.now(), text: `${name} moved in.` }],
  team: (["pm", "architect", "senior_dev", "junior_dev", "qa"] as const).map((role, i) => person(role, NAMES[id.length % 2]![i]!, 31 + i * 3)),
});

// ---- Time passing ----------------------------------------------------------

export type Action =
  | { do: "beat"; id: string }
  | { do: "next"; id: string }
  | { do: "answer"; id: string; who: Role; text: string }
  | { do: "approve"; id: string; card: number; changes?: string }
  | { do: "write"; id: string; who: Role; text: string }
  | { do: "comment"; id: string; card: number; text: string }
  | { do: "add"; id: string; title: string; want: string }
  | { do: "pause"; id: string }
  | { do: "limit"; id: string; limit: number }
  | { do: "new"; name: string; folder: string };

let count = 1;
const set = (co: Co, role: Role, state: ActivityState, doing: string): Co => ({ ...co, team: co.team.map((p) => (p.role === role ? { ...p, state, doing } : p)) });
const note = (co: Co, n: number, change: (note: Note) => Partial<Note>): Co => ({ ...co, notes: co.notes.map((it) => (it.n === n ? { ...it, ...change(it) } : it)) });
const tell = (co: Co, text: string): Co => ({ ...co, news: [{ at: Date.now(), text }, ...co.news].slice(0, 12) });
const say = (co: Co, who: Role, text: string): Co => ({ ...co, saying: { id: count++, who, text } });
const nameOf = (co: Co, role: Role) => co.team.find((p) => p.role === role)!.name;
export const isAsking = (co: Co, role: Role) => co.asks.some(({ who }) => who === role);

function change(co: Co, action: Exclude<Action, { do: "new" }>): Co {
  switch (action.do) {
    case "beat": {
      if (co.paused || !co.beats.length) return co;
      const beat = co.beats[co.beat % co.beats.length]!;
      let next: Co = { ...co, beat: co.beat + 1, used: co.used + 0.03 };
      for (const [role, [state, doing]] of Object.entries(beat.do) as [Role, [ActivityState, string]][]) if (!isAsking(co, role)) next = set(next, role, state, doing);
      if (beat.say && !beat.say.slice(0, 2).some((role) => isAsking(co, role as Role))) next.handoff = { id: count++, from: beat.say[0], to: beat.say[1], text: beat.say[2] };
      return next;
    }
    case "next": {
      const [first, ...later] = co.later;
      if (!first || co.asks.length || co.paused) return co;
      const next = set({ ...co, later, asks: [first.ask] }, first.ask.who, "waiting", first.ask.kind === "approval" ? "Has something for you to look at" : "Waiting for your answer");
      return first.note ? note(next, first.ask.card, () => first.note!) : next;
    }
    case "answer": {
      const ask = co.asks.find(({ who }) => who === action.who);
      let next = { ...co, asks: co.asks.filter((it) => it !== ask) };
      next = set(next, action.who, "typing", "Back to work with your answer");
      if (ask) next = note(next, ask.card, ({ said }) => ({ said: [...said, { who: action.who, text: ask.text }, { who: "you", text: action.text }] }));
      return say(next, action.who, "Perfect, thank you!");
    }
    case "approve": {
      const ask = co.asks.find(({ kind, card }) => kind === "approval" && card === action.card);
      const { title } = co.notes.find(({ n }) => n === action.card)!;
      let next = { ...co, asks: co.asks.filter((it) => it !== ask) };
      const pm = nameOf(co, "pm");
      if (action.changes) {
        next = note(next, action.card, ({ said }) => ({ column: "in_progress", said: [...said, { who: "you", text: action.changes! }] }));
        next = set(next, "pm", "talking", "Telling Petra what to change");
        return tell(say(next, "pm", "Got it. I'll pass it on."), `You asked for changes to “${title}”.`);
      }
      next = note(next, action.card, () => ({ column: "done" }));
      next = set(next, "pm", "idle", "Very pleased");
      return tell(say(next, "pm", "Hooray! It's live."), `You approved “${title}”. ${pm} did a little dance.`);
    }
    case "write":
      return say(note(co, -1, () => ({})), action.who, "On it!");
    case "comment":
      return say(note(co, action.card, ({ said }) => ({ said: [...said, { who: "you", text: action.text }] })), "pm", "I saw your note.");
    case "add": {
      const n = Math.max(0, ...co.notes.map((it) => it.n)) + 1;
      const next = { ...co, notes: [{ n, title: action.title, want: action.want, column: "inbox" as const, colour: COLOURS[n % COLOURS.length]!, said: [] }, ...co.notes] };
      return tell(say(isAsking(co, "pm") ? next : set(next, "pm", "reading", `Reading “${action.title}”`), "pm", "Ooh, a new one!"), `You added “${action.title}”.`);
    }
    case "pause":
      return { ...co, paused: !co.paused, team: co.team.map((p) => (!co.paused && !isAsking(co, p.role) ? { ...p, state: "idle", doing: "Work is paused" } : p)) };
    case "limit":
      return { ...co, limit: action.limit };
  }
}

function reduce(all: Co[], action: Action): Co[] {
  if (action.do === "new") return [...all, newCompany(`co-${all.length}`, action.name, action.folder)];
  return all.map((co) => (co.id === action.id ? change(co, action) : co));
}

export function useCompanies() {
  const [all, act] = useReducer(reduce, [GUILD, GARDEN, TOOLS, MARKET]);
  useEffect(() => {
    const timers = [GUILD, GARDEN, TOOLS, MARKET].flatMap(({ id }, i) => [
      setInterval(() => act({ do: "beat", id }), 8000 + i * 1300),
      setInterval(() => act({ do: "next", id }), 45_000),
    ]);
    return () => timers.forEach(clearInterval);
  }, []);
  return [all, act] as const;
}
