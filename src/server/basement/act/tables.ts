// What acting keeps in compAIny's database: work orders with what is on them, and the lists the
// room shows (the printer, notices, refusals, rules, the notebook).
//
// The jobs are also the journal: what is about to run is written down before it runs, and its
// result after. So after a crash it's known what was cut off.
import type { Database } from "bun:sqlite";
import type { Happening, NoteEntry, Notice, OrderState, Refusal, Via, WorkOrder } from "../../../shared/basement.ts";
import type { Store } from "../../store.ts";
import type { Prepared as Looked } from "../ops/index.ts";
import type { ActionWords, Asker, Found, Prepared, Reason, StoredRule } from "../policy/index.ts";

/** A work order as it's kept. What follows from its jobs, such as its state, is kept too, to be found by. */
export interface Order extends Omit<WorkOrder, "items"> {
  /** It ran by itself, so there was nothing to ask and the room doesn't list it. */
  hidden: boolean;
  /** The owner was asked. Otherwise it was their own click, or a rule. */
  asked: boolean;
  /** The tech's turn it came from. */
  turn: string | null;
  /** The logbook row that this undoes. */
  undoes: string | null;
}

/** `waiting` for an answer, then `approved` until it's its turn. The rest is as in `OrderState`. */
export type JobState = "waiting" | Exclude<OrderState, "pending">;

/** One thing on a work order. */
export interface Job {
  id: string;
  orderId: string;
  state: JobState;
  asker: Asker;
  turn: string | null;
  /** A rule or autopilot allowed it, so it's decided anew before it runs. */
  automatic: boolean;
  ruleId: string | null;
  prepared: Prepared;
  /** What the hands found, which they compare with before they do it. */
  looked: Looked;
  found: Found;
  words: ActionWords;
  tier: WorkOrder["tier"];
  localOnly: boolean;
  admin: boolean;
  canAlways: boolean;
  /** The owner does it although it's protected: until when that holds. It's for this one job, which runs once. */
  overrideUntil: number | null;
  code: Reason;
  /** Bytes it removes, as long as it isn't done; then those it did remove. */
  bytes: number;
  /** Who said yes, or no. */
  by: Via | "you" | null;
  /** When it was last picked up, or null. */
  startedAt: number | null;
  result: string | null;
}

interface Lists {
  happening: Happening;
  notice: Notice;
  refusal: Refusal;
  rule: StoredRule;
  note: NoteEntry;
}

const DAY = 24 * 60 * 60_000;
/** How long an answered work order stays. The logbook has it for longer. */
const KEEP_ORDERS = 30 * DAY;

const column = (name: string, type = "TEXT") => `${name} ${type} GENERATED ALWAYS AS (json_extract(data, '$.${name}')) VIRTUAL`;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS basement_orders (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("state")}, ${column("at", "INTEGER")}, ${column("hidden", "INTEGER")});
CREATE TABLE IF NOT EXISTS basement_jobs (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("orderId")}, ${column("state")}, ${column("turn")}, ${column("startedAt", "INTEGER")});
CREATE TABLE IF NOT EXISTS basement_lists (n INTEGER PRIMARY KEY, list TEXT NOT NULL, id TEXT NOT NULL, data TEXT NOT NULL, UNIQUE (list, id));
CREATE INDEX IF NOT EXISTS basement_orders_state ON basement_orders (state);
CREATE INDEX IF NOT EXISTS basement_jobs_order ON basement_jobs (orderId);
CREATE INDEX IF NOT EXISTS basement_jobs_state ON basement_jobs (state);
CREATE INDEX IF NOT EXISTS basement_jobs_started ON basement_jobs (startedAt);
`;

export class Tables {
  private db: Database;

  constructor(readonly store: Store) {
    this.db = store.database;
    this.db.run(SCHEMA);
  }

  private all<T>(sql: string, ...values: (string | number)[]): T[] {
    return (this.db.query(sql).all(...values) as { data: string }[]).map(({ data }) => JSON.parse(data) as T);
  }
  private put(table: "basement_orders" | "basement_jobs", row: { id: string }) {
    this.store.tx(() => this.db.query(`INSERT INTO ${table} (id, data) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET data = ?2`).run(row.id, JSON.stringify(row)));
  }

  // ---- Work orders

  putOrder = (order: Order) => this.put("basement_orders", order);
  putJob = (job: Job) => this.put("basement_jobs", job);
  order = (id: string): Order | null => this.all<Order>("SELECT data FROM basement_orders WHERE id = ?", id)[0] ?? null;
  job = (id: string): Job | null => this.all<Job>("SELECT data FROM basement_jobs WHERE id = ?", id)[0] ?? null;
  jobs = (orderId: string): Job[] => this.all("SELECT data FROM basement_jobs WHERE orderId = ? ORDER BY n", orderId);
  jobsIn = (state: JobState): Job[] => this.all("SELECT data FROM basement_jobs WHERE state = ? ORDER BY n", state);
  /** Everything a turn of the tech asked for. */
  jobsOf = (turn: string): Job[] => this.all("SELECT data FROM basement_jobs WHERE turn = ? ORDER BY n", turn);
  /** What was picked up since then. */
  jobsSince = (at: number): Job[] => this.all("SELECT data FROM basement_jobs WHERE startedAt > ? ORDER BY n", at);
  pending = (): Order[] => this.all("SELECT data FROM basement_orders WHERE state = 'pending' ORDER BY n");

  /** The ones that wait, and the last few that don't, oldest first. */
  shown = (few: number): Order[] =>
    this.all("SELECT data FROM basement_orders WHERE state = 'pending' OR n IN (SELECT n FROM basement_orders WHERE hidden = 0 AND state <> 'pending' ORDER BY n DESC LIMIT ?) ORDER BY n", few);

  // ---- Lists

  list<K extends keyof Lists>(list: K): Lists[K][] {
    return this.all("SELECT data FROM basement_lists WHERE list = ? ORDER BY n", list);
  }
  get<K extends keyof Lists>(list: K, id: string): Lists[K] | null {
    return this.all<Lists[K]>("SELECT data FROM basement_lists WHERE list = ? AND id = ?", list, id)[0] ?? null;
  }
  /** Puts it in the place of the one with its id, or at the end. With `keep`, the oldest ones beyond that go. */
  set<K extends keyof Lists>(list: K, item: Lists[K], keep?: number) {
    this.store.tx(() => {
      this.db.query("INSERT INTO basement_lists (list, id, data) VALUES (?1, ?2, ?3) ON CONFLICT (list, id) DO UPDATE SET data = ?3").run(list, item.id, JSON.stringify(item));
      if (keep) this.db.query("DELETE FROM basement_lists WHERE list = ?1 AND n <= (SELECT n FROM basement_lists WHERE list = ?1 ORDER BY n DESC LIMIT 1 OFFSET ?2)").run(list, keep);
    });
  }
  remove(list: keyof Lists, id: string): boolean {
    return this.store.tx(() => this.db.query("DELETE FROM basement_lists WHERE list = ? AND id = ?").run(list, id).changes > 0);
  }

  prune(now: number) {
    this.store.tx(() => {
      this.db.query("DELETE FROM basement_orders WHERE at < ? AND state NOT IN ('pending', 'approved', 'running')").run(now - KEEP_ORDERS);
      this.db.run("DELETE FROM basement_jobs WHERE orderId NOT IN (SELECT id FROM basement_orders)");
    });
  }
}
