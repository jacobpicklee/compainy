// The Janitor throws away old build leftovers in the owner's checkout, at night or when the
// owner asks. They are ordinary code: no turn ever starts for them. What may go is decided in
// leftovers.ts. This is about when, and what the owner hears about it.
import type { Agent, Cleaning, Company, Leftover } from "../../shared/types.ts";
import { messageOf, Refusal } from "../errors.ts";
import { GB, lookAround, reach, total } from "../leftovers.ts";
import { type Engine, newMessage, type Run } from "./index.ts";
import { CLEANING_HOUR } from "./limits.ts";

const keyOf = (companyId: string) => `cleaning:${companyId}`;
const lastKey = (companyId: string) => `cleaned:${companyId}`;
/** Big things that aren't on the list and that the owner has heard about. */
const toldKey = (companyId: string) => `found:${companyId}`;

// Only the day of the last round is stored. So a Mac that was asleep at that hour cleans later, as
// long as it's still the same day, and days that were missed are over.
const dayKey = (companyId: string) => `daily:${keyOf(companyId)}`;
const today = (engine: Engine) => new Date(engine.now()).toDateString();

/** When today's round may start, which can be over already, or null if it has been. */
function roundDue(engine: Engine, companyId: string): number | null {
  const day = today(engine);
  if (engine.store.get(dayKey(companyId)) === day) return null;
  // Counted from now, because the tests have a clock of their own.
  return Date.now() + new Date(day).setHours(CLEANING_HOUR) - engine.now();
}

/** Why nothing may be thrown away now, or null. Work in progress may be using it, and a deploy builds in there. */
function obstacle(engine: Engine, { id }: Company): string | null {
  const { store } = engine;
  if (!engine.hired(id, "janitor")) return "Nobody has the job of Janitor here.";
  // Nobody has begun with a card that waits for others, and that can take days.
  const card = store.cards(id).find((card) => !["inbox", "approval", "done", "cancelled"].includes(card.column) && !engine.inTheWay(card).length);
  if (card) return card.column === "deploying" ? `Card ${card.number} is merged but not live yet.` : `Card ${card.number} is in progress.`;
  if (engine.isDeploying(id)) return "A deploy is still running.";
  const job = store.jobs("running").find(({ companyId }) => companyId === id);
  return job ? `Somebody is working on card ${engine.card(job.cardId).number}.` : null;
}

const blocked = (engine: Engine, company: Company) => (engine.running.has(keyOf(company.id)) ? "The Janitor is cleaning already." : obstacle(engine, company));

/** When the Janitor may start on their daily round, or null if they can't now or there is nothing more to do today. */
export function janitorDue(engine: Engine, company: Company): number | null {
  if (company.paused || engine.running.has(keyOf(company.id)) || !engine.hired(company.id, "janitor")) return null;
  const due = roundDue(engine, company.id);
  // Whatever is in the way wakes the engine when it's over.
  return due !== null && due <= Date.now() && obstacle(engine, company) ? null : due;
}

/** Stops a round that hasn't thrown anything away yet, when something has come in between. */
export function giveWay(engine: Engine, company: Company) {
  const run = engine.running.get(keyOf(company.id));
  if (run && obstacle(engine, company)) run.abort.abort();
}

const look = (engine: Engine, companyId: string, finds: boolean, signal?: AbortSignal) => {
  const { repoPath, defaultBranch, settings } = engine.company(companyId);
  return lookAround({ repoPath, branch: defaultBranch, rules: settings.cleaning ?? [], now: engine.now(), signal }, finds);
};

export async function cleaning(engine: Engine, companyId: string): Promise<Cleaning> {
  const seen = await look(engine, companyId, true);
  return { ...seen, blocked: blocked(engine, engine.company(companyId)), last: engine.store.get(lastKey(companyId)) };
}

/** Cleans now, because the owner wants it. Returns what is left. */
export async function cleanNow(engine: Engine, companyId: string): Promise<Cleaning> {
  const company = engine.company(companyId);
  const why = blocked(engine, company);
  if (why) throw new Refusal(why);
  await startCleaning(engine, company);
  return cleaning(engine, companyId);
}

/** Rejects when the round was stopped, or went wrong, which is in the log by then. */
export function startCleaning(engine: Engine, company: Company): Promise<void> {
  const { store } = engine;
  const key = keyOf(company.id);
  const janitor = engine.hired(company.id, "janitor")!;
  const run: Run = {
    jobId: key,
    agentId: janitor.id,
    cardId: "",
    turnId: null,
    cwd: null,
    abort: new AbortController(),
    lastSign: Date.now(),
    done: Promise.resolve(),
  };
  const markDay = () => {
    const due = roundDue(engine, company.id);
    // What the owner asks for before that hour doesn't replace the round at night.
    if (due !== null && due <= Date.now()) store.set(dayKey(company.id), today(engine));
  };
  const work = async () => {
    try {
      const { found, thrownAway } = await clean(engine, company, janitor, run);
      store.tx(() => {
        // When the server stops in between, the rest goes after the next start.
        if (!engine.isStopped) markDay();
        store.set(lastKey(company.id), { at: engine.now(), bytes: total(thrownAway) } satisfies Cleaning["last"]);
        tell(engine, janitor, thrownAway, found);
      });
    } catch (error) {
      if (engine.isStopped) throw error;
      // Not today's round then. It's tried again once nothing is in the way.
      if (run.abort.signal.aborted) throw new Refusal(`${obstacle(engine, company) ?? "Something came in between."} Nothing was thrown away.`);
      store.tx(() => {
        markDay();
        engine.log({ companyId: company.id, agentId: janitor.id }, `${janitor.name} couldn't clean. ${messageOf(error)}`, "error");
      });
      throw error;
    }
  };

  engine.running.set(key, run);
  store.setActivity(janitor.id, { state: "running", detail: "Throwing away old builds", cardId: null, taskId: null });
  const round = work().finally(() => {
    engine.running.delete(key);
    if (engine.isStopped) return;
    engine.rest(janitor.id);
    engine.poke();
  });
  run.done = round.catch(() => {});
  return round;
}

async function clean(engine: Engine, { id, repoPath }: Company, janitor: Agent, { abort }: Run): Promise<{ thrownAway: Leftover[]; found: Leftover[] }> {
  const { signal } = abort;
  const repo = engine.repo(id);
  const { going, found } = await look(engine, id, true, signal);
  if (!going.length) return { thrownAway: [], found };

  const thrownAway: Leftover[] = [];
  // No worktree is cloned from the checkout meanwhile, nothing is merged, and a deploy waits.
  await repo.lock(async () => {
    // All of it is looked at again, with the rules as they are now. That takes about a second for 300,000 files.
    const { going } = await look(engine, id, false, signal);
    giveWay(engine, engine.company(id));
    signal.throwIfAborted();
    for (const thing of going) {
      if (engine.isStopped) break;
      try {
        const { there, problem } = await reach(repoPath, thing.path);
        if (!there || problem) throw new Error(problem ?? "It's gone already.");
        await repo.throwAway(thing.path);
        thrownAway.push(thing);
      } catch (error) {
        engine.log({ companyId: id, agentId: janitor.id }, `${janitor.name} couldn't throw away ${thing.path}. ${messageOf(error)}`, "warn");
      }
    }
  });
  engine.inBackground(repo.emptyTrash());
  return { thrownAway, found };
}

/** Tells the owner what went, and once about each big thing that isn't on the list. Call inside a transaction. */
function tell(engine: Engine, { id, companyId }: Agent, thrownAway: Leftover[], found: Leftover[]) {
  const { store } = engine;
  const told = store.get<string[]>(toldKey(companyId)) ?? [];
  const news = found.filter(({ path }) => !told.includes(path));
  if (news.length) store.set(toldKey(companyId), [...told, ...news.map(({ path }) => path)]);
  if (!thrownAway.length && !news.length) return;
  const body = [
    thrownAway.length ? `Threw away ${size(total(thrownAway))}: ${thrownAway.map(({ path }) => `\`${path}\``).join(", ")}.` : null,
    news.length ? `Big, unchanged for two weeks or more, and not on my list: ${news.map(({ path, bytes }) => `\`${path}\` (${size(bytes)})`).join(", ")}. If it can go, add it to my list.` : null,
  ].filter(Boolean).join("\n\n");
  const bubble = thrownAway.length ? "All swept up!" : "Does anybody still need this?";
  store.putMessage(newMessage({ companyId, cardId: null, from: id, to: "user", kind: "report", body, bubble }));
}

/** Stops a round that is still measuring, when the Janitor is let go. */
export const dismissJanitor = (engine: Engine, { companyId }: Agent) => engine.running.get(keyOf(companyId))?.abort.abort();

const size = (bytes: number) => (bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : bytes >= 1e6 ? `${Math.round(bytes / 1e6)} MB` : "less than 1 MB");
