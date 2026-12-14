// SQLite tables and the event log. Every put writes the row and its event in
// the same transaction; listeners hear about it only after the commit.
import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import type {
  Agent,
  Card,
  Company,
  CompanyEvent,
  EventBody,
  Idea,
  Message,
  Task,
  Turn,
} from "../shared/types.ts";

export type JobKind =
  | "pm.review"
  | "pm.wrap_up"
  | "uiux.mockup"
  | "qa.reproduce"
  | "architect.design"
  | "architect.sign_off"
  | "architect.escalation"
  | "architect.settle"
  | "dev.work"
  | "dev.fix"
  | "reviewer.review"
  | "qa.test"
  | "infosec.check"
  | "answer";

export type JobState = "queued" | "running" | "waiting" | "done" | "failed" | "cancelled";

/** Why a job that already started is being picked up again. */
export type Nudge =
  | { type: "answer"; messageId: string }
  | { type: "reminder" }
  | { type: "continue"; why: string };

/** What an agent's tool call decided. Stored at once, acted on when the turn ends. */
export type JobResult =
  | { type: "asked"; messageId: string }
  /** From the PM. `mockup`: the owner should see one before the design. `bug`: QA should make it happen before that. */
  | { type: "submitted"; mockup?: boolean; bug?: boolean }
  | { type: "qa"; passed: boolean }
  | { type: "review"; approved: boolean }
  /** The Architect's word on a review. Without changes, the work goes on as it is. */
  | { type: "settled"; changes: string | null }
  /** Whoever had the job doesn't work here any more. Only its last step is left. */
  | { type: "skipped" };

export interface Job {
  id: string;
  companyId: string;
  agentId: string;
  cardId: string;
  taskId: string | null;
  kind: JobKind;
  state: JobState;
  data: {
    /** answer: the message to reply to. */
    messageId?: string;
    /** architect.design: what the owner wants changed. */
    changes?: string;
    /** dev.*: branch the server merges into the task first, leaving conflicts for the developer. */
    mergeFrom?: "card" | "default";
    /** dev.fix: the Architect rewrote the task. */
    revised?: boolean;
    /** dev.fix: the Code Reviewer sent it back. */
    review?: boolean;
    /** dev.fix: what the Architect wants changed after the Code Reviewer kept sending it back. */
    settled?: string;
    /** architect.escalation: the owner has to answer first. */
    stuck?: boolean;
  };
  result: JobResult | null;
  waitingOn: string | null;
  nudge: Nudge | null;
  /** The session that has already been given this job's full prompt. */
  promptedSession: string | null;
  reminders: number;
  continues: number;
  errors: number;
  notBefore: number;
  error: string | null;
  createdAt: number;
}

type Row = { id: string };
type Param = string | number | null;

class Table<T extends Row> {
  constructor(
    private db: Database,
    private name: string,
  ) {}

  get(id: string): T | null {
    const row = this.db.query(`SELECT data FROM ${this.name} WHERE id = ?`).get(id) as { data: string } | null;
    return row && (JSON.parse(row.data) as T);
  }

  /** In creation order. */
  where(sql: string, ...params: Param[]): T[] {
    const rows = this.db.query(`SELECT data FROM ${this.name} WHERE ${sql}`).all(...params) as { data: string }[];
    return rows.map((row) => JSON.parse(row.data) as T);
  }

  put(row: T) {
    this.db
      .query(`INSERT INTO ${this.name} (id, data) VALUES (?1, ?2) ON CONFLICT (id) DO UPDATE SET data = ?2`)
      .run(row.id, JSON.stringify(row));
  }
}

const column = (name: string, type = "TEXT") =>
  `${name} ${type} GENERATED ALWAYS AS (json_extract(data, '$.${name}')) VIRTUAL`;

const SCHEMA = `
CREATE TABLE IF NOT EXISTS companies (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS agents (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("companyId")});
CREATE TABLE IF NOT EXISTS cards (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("companyId")}, ${column("column")});
CREATE TABLE IF NOT EXISTS tasks (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("companyId")}, ${column("cardId")});
CREATE TABLE IF NOT EXISTS ideas (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("companyId")}, ${column("number", "INTEGER")}, ${column("status")}, ${column("updatedAt", "INTEGER")});
CREATE TABLE IF NOT EXISTS messages (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("companyId")}, ${column("cardId")});
CREATE TABLE IF NOT EXISTS turns (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("companyId")}, ${column("startedAt", "INTEGER")}, ${column("endedAt", "INTEGER")});
CREATE TABLE IF NOT EXISTS jobs (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL, ${column("cardId")}, ${column("state")});
CREATE TABLE IF NOT EXISTS sessions (agentId TEXT, scope TEXT, sessionId TEXT NOT NULL, PRIMARY KEY (agentId, scope));
CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS events (seq INTEGER PRIMARY KEY AUTOINCREMENT, companyId TEXT NOT NULL, at INTEGER NOT NULL, body TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS cards_company ON cards (companyId);
CREATE INDEX IF NOT EXISTS tasks_card ON tasks (cardId);
CREATE INDEX IF NOT EXISTS tasks_company ON tasks (companyId);
CREATE INDEX IF NOT EXISTS ideas_company ON ideas (companyId);
CREATE INDEX IF NOT EXISTS messages_card ON messages (cardId);
CREATE INDEX IF NOT EXISTS messages_company ON messages (companyId);
CREATE INDEX IF NOT EXISTS turns_company ON turns (companyId, startedAt);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs (state);
CREATE INDEX IF NOT EXISTS jobs_card ON jobs (cardId);
CREATE INDEX IF NOT EXISTS events_company ON events (companyId, seq);
`;

export class Store {
  private db: Database;
  private depth = 0;
  private pending: CompanyEvent[] = [];
  private listeners = new Set<(events: CompanyEvent[]) => void>();

  private companyTable: Table<Company>;
  private agentTable: Table<Agent>;
  private cardTable: Table<Card>;
  private taskTable: Table<Task>;
  private ideaTable: Table<Idea>;
  private messageTable: Table<Message>;
  private turnTable: Table<Turn>;
  private jobTable: Table<Job>;

  constructor(home: string) {
    mkdirSync(home, { recursive: true, mode: 0o700 });
    this.db = new Database(join(home, "compainy.db"), { create: true, strict: true });
    try {
      // Held until close, so two servers can never run the same jobs.
      this.db.run("PRAGMA locking_mode = EXCLUSIVE");
      this.db.run("PRAGMA journal_mode = WAL");
      this.db.run("PRAGMA synchronous = FULL");
      this.db.run(SCHEMA);
      this.db.run("BEGIN IMMEDIATE; COMMIT");
    } catch (error) {
      this.db.close();
      if ((error as { code?: string }).code?.startsWith("SQLITE_BUSY")) {
        throw new Error(`Another compAIny server is already using ${home}. Stop it first.`);
      }
      throw error;
    }
    this.companyTable = new Table(this.db, "companies");
    this.agentTable = new Table(this.db, "agents");
    this.cardTable = new Table(this.db, "cards");
    this.taskTable = new Table(this.db, "tasks");
    this.ideaTable = new Table(this.db, "ideas");
    this.messageTable = new Table(this.db, "messages");
    this.turnTable = new Table(this.db, "turns");
    this.jobTable = new Table(this.db, "jobs");
  }

  close() {
    this.db.close();
  }

  /** Called with the events of each transaction, once it has committed. */
  onCommit(listener: (events: CompanyEvent[]) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  /** All or nothing. Nested calls join the outer transaction. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth = 1;
    this.pending = [];
    let result: T;
    try {
      result = this.db.transaction(fn).immediate() as T;
    } catch (error) {
      this.pending = [];
      throw error;
    } finally {
      this.depth = 0;
    }
    const events = this.pending;
    this.pending = [];
    for (const listener of this.listeners) {
      try {
        listener(events);
      } catch (error) {
        console.error("Event listener failed:", error);
      }
    }
    return result;
  }

  emit(companyId: string, body: EventBody) {
    this.tx(() => {
      const at = Date.now();
      const row = this.db
        .query("INSERT INTO events (companyId, at, body) VALUES (?, ?, ?) RETURNING seq")
        .get(companyId, at, JSON.stringify(body)) as { seq: number };
      this.pending.push({ seq: row.seq, companyId, at, body });
    });
  }

  events(companyId: string, after: number, limit: number): CompanyEvent[] {
    const rows = this.db
      .query("SELECT seq, at, body FROM events WHERE companyId = ? AND seq > ? ORDER BY seq LIMIT ?")
      .all(companyId, after, limit) as { seq: number; at: number; body: string }[];
    return rows.map((row) => ({ seq: row.seq, companyId, at: row.at, body: JSON.parse(row.body) as EventBody }));
  }

  /** False when events after `seq` may be missing from the log, or `seq` comes from another log. */
  hasEventsSince(seq: number): boolean {
    const { first } = this.db.query("SELECT COALESCE(MIN(seq), 1) AS first FROM events").get() as { first: number };
    return seq >= first - 1 && seq <= this.lastSeq();
  }

  lastSeq(): number {
    return (this.db.query("SELECT COALESCE(MAX(seq), 0) AS seq FROM events").get() as { seq: number }).seq;
  }

  // ---- Companies and agents

  company(id: string) {
    return this.companyTable.get(id);
  }
  companies() {
    return this.companyTable.where("1 ORDER BY n");
  }
  putCompany(company: Company) {
    this.tx(() => {
      this.companyTable.put(company);
      this.emit(company.id, { type: "company.updated", company });
    });
  }

  agent(id: string) {
    return this.agentTable.get(id);
  }
  agents(companyId: string) {
    return this.agentTable.where("companyId = ? ORDER BY n", companyId);
  }
  putAgent(agent: Agent) {
    this.tx(() => {
      this.agentTable.put(agent);
      this.emit(agent.companyId, { type: "agent.updated", agent });
    });
  }
  /** Does nothing when the agent is already doing exactly that. */
  setActivity(agentId: string, next: Omit<Agent["activity"], "since">) {
    this.tx(() => {
      const agent = this.agentTable.get(agentId);
      if (!agent) return;
      const now = agent.activity;
      if (
        now.state === next.state &&
        now.detail === next.detail &&
        now.cardId === next.cardId &&
        now.taskId === next.taskId
      )
        return;
      const activity = { ...next, since: Date.now() };
      this.agentTable.put({ ...agent, activity });
      this.emit(agent.companyId, { type: "agent.activity", agentId, activity });
    });
  }

  // ---- Cards and tasks

  card(id: string) {
    return this.cardTable.get(id);
  }
  cards(companyId: string) {
    return this.cardTable.where("companyId = ? ORDER BY n", companyId);
  }
  putCard(card: Card) {
    this.tx(() => {
      this.cardTable.put(card);
      this.emit(card.companyId, { type: "card.updated", card });
    });
  }
  updateCard(id: string, patch: Partial<Card>): Card {
    const card = { ...this.must(this.card(id), "card"), ...patch, updatedAt: Date.now() };
    this.putCard(card);
    return card;
  }

  task(id: string) {
    return this.taskTable.get(id);
  }
  tasks(cardId: string) {
    return this.taskTable.where("cardId = ? ORDER BY n", cardId);
  }
  companyTasks(companyId: string) {
    return this.taskTable.where("companyId = ? ORDER BY n", companyId);
  }
  putTask(task: Task) {
    this.tx(() => {
      this.taskTable.put(task);
      this.emit(task.companyId, { type: "task.updated", task });
    });
  }
  updateTask(id: string, patch: Partial<Task>): Task {
    const task = { ...this.must(this.task(id), "task"), ...patch, updatedAt: Date.now() };
    this.putTask(task);
    return task;
  }

  // ---- Ideas

  idea(id: string) {
    return this.ideaTable.get(id);
  }
  ideaByNumber(companyId: string, number: number): Idea | null {
    return this.ideaTable.where("companyId = ? AND number = ?", companyId, number)[0] ?? null;
  }
  /** Every open one, and the newest that were decided. */
  ideas(companyId: string, decided = 50) {
    return this.ideaTable.where(
      `companyId = ?1 AND (status = 'open' OR n IN (SELECT n FROM ideas WHERE companyId = ?1 AND status != 'open' ORDER BY updatedAt DESC, n DESC LIMIT ?2)) ORDER BY n`,
      companyId, decided,
    );
  }
  lastIdeaNumber(companyId: string): number {
    return (this.db.query("SELECT COALESCE(MAX(number), 0) AS number FROM ideas WHERE companyId = ?").get(companyId) as { number: number }).number;
  }
  putIdea(idea: Idea) {
    this.tx(() => {
      this.ideaTable.put(idea);
      this.emit(idea.companyId, { type: "idea.updated", idea });
    });
  }

  // ---- Messages and turns

  message(id: string) {
    return this.messageTable.get(id);
  }
  cardMessages(cardId: string) {
    return this.messageTable.where("cardId = ? ORDER BY n", cardId);
  }
  recentMessages(companyId: string, limit: number) {
    return this.messageTable.where("companyId = ? ORDER BY n DESC LIMIT ?", companyId, limit).reverse();
  }
  /** What the owner and this agent last said to each other about a card, or about none. */
  talk(companyId: string, cardId: string | null, agentId: string, limit: number) {
    return this.messageTable
      .where(
        `companyId = ?1 AND cardId IS ?2
          AND ((json_extract(data, '$.from') = 'user' AND json_extract(data, '$.to') = ?3) OR (json_extract(data, '$.from') = ?3 AND json_extract(data, '$.to') = 'user'))
          ORDER BY n DESC LIMIT ?4`,
        companyId, cardId, agentId, limit,
      )
      .reverse();
  }
  putMessage(message: Message) {
    this.tx(() => {
      this.messageTable.put(message);
      this.emit(message.companyId, { type: "message.updated", message });
    });
  }

  turn(id: string) {
    return this.turnTable.get(id);
  }
  recentTurns(companyId: string, limit: number) {
    return this.turnTable.where("companyId = ? ORDER BY n DESC LIMIT ?", companyId, limit).reverse();
  }
  openTurns() {
    return this.turnTable.where("endedAt IS NULL ORDER BY n");
  }
  putTurn(turn: Turn) {
    this.tx(() => {
      this.turnTable.put(turn);
      this.emit(turn.companyId, { type: "turn.updated", turn });
    });
  }
  /** What the turns on each card cost. */
  usdByCard(companyId: string): Map<string, number> {
    const rows = this.db
      .query("SELECT json_extract(data, '$.cardId') AS cardId, SUM(json_extract(data, '$.usage.estimatedUsd')) AS usd FROM turns WHERE companyId = ? GROUP BY 1")
      .all(companyId) as { cardId: string | null; usd: number | null }[];
    return new Map(rows.flatMap(({ cardId, usd }) => (cardId ? [[cardId, usd ?? 0]] : [])));
  }
  usdSince(companyId: string, since: number): number {
    const row = this.db
      .query(
        "SELECT COALESCE(SUM(json_extract(data, '$.usage.estimatedUsd')), 0) AS usd FROM turns WHERE companyId = ? AND startedAt >= ?",
      )
      .get(companyId, since) as { usd: number };
    return row.usd;
  }

  // ---- Jobs. Internal, so they make no events.

  job(id: string) {
    return this.jobTable.get(id);
  }
  jobs(state: JobState) {
    return this.jobTable.where("state = ? ORDER BY n", state);
  }
  cardJobs(cardId: string) {
    return this.jobTable.where("cardId = ? ORDER BY n", cardId);
  }
  putJob(job: Job) {
    this.tx(() => this.jobTable.put(job));
  }
  updateJob(id: string, patch: Partial<Job>): Job {
    const job = { ...this.must(this.job(id), "job"), ...patch };
    this.putJob(job);
    return job;
  }

  session(agentId: string, scope: string): string | null {
    const row = this.db.query("SELECT sessionId FROM sessions WHERE agentId = ? AND scope = ?").get(agentId, scope) as {
      sessionId: string;
    } | null;
    return row?.sessionId ?? null;
  }
  setSession(agentId: string, scope: string, sessionId: string | null) {
    this.tx(() => {
      if (sessionId === null) this.db.query("DELETE FROM sessions WHERE agentId = ? AND scope = ?").run(agentId, scope);
      else this.db.query("INSERT OR REPLACE INTO sessions VALUES (?, ?, ?)").run(agentId, scope, sessionId);
    });
  }

  // ---- Small internal facts: settings, plan usage, git bookkeeping

  get<T>(key: string): T | null {
    const row = this.db.query("SELECT value FROM kv WHERE key = ?").get(key) as { value: string } | null;
    return row && (JSON.parse(row.value) as T);
  }
  set(key: string, value: unknown) {
    this.tx(() => {
      if (value === null) this.db.query("DELETE FROM kv WHERE key = ?").run(key);
      else this.db.query("INSERT OR REPLACE INTO kv VALUES (?, ?)").run(key, JSON.stringify(value));
    });
  }
  keys(prefix: string): string[] {
    const rows = this.db.query("SELECT key FROM kv WHERE substr(key, 1, ?) = ?").all(prefix.length, prefix) as {
      key: string;
    }[];
    return rows.map((row) => row.key.slice(prefix.length));
  }

  private must<T>(value: T | null, what: string): T {
    if (!value) throw new Error(`That ${what} doesn't exist.`);
    return value;
  }
}
