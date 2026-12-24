// The basement's own tables in compAIny's database: what was measured, what was found on the Mac,
// and what the owner added to the protected set.
import type { SeriesId } from "../../shared/basement.ts";
import type { Store } from "../store.ts";

export const MINUTE = 60_000;
export const QUARTER = 15 * MINUTE;
const DAY = 24 * 60 * MINUTE;
/** How long each is kept, in milliseconds. */
export const KEEP = { minutes: 7 * DAY, quarters: 90 * DAY, found: 90 * DAY };

/** What a series was during a minute or a quarter of an hour. `n` is how often it was measured. */
export interface Bucket {
  series: SeriesId;
  at: number;
  n: number;
  value: number;
  low: number;
  high: number;
}

/** What a source found, or why it couldn't look. After a failure, the last good items stay. */
export interface Found {
  at: number;
  checkedAt: number;
  items: Item[];
  unavailable: string | null;
}
/** One thing of a source, such as an app. The key says which one it is, whatever else changes. */
export type Item = { key: string };

export interface Change {
  at: number;
  source: string;
  kind: "added" | "removed" | "changed";
  key: string;
  text: string;
}

/** Something the owner added to the protected set, or a suggestion they confirmed. */
export interface Kept {
  id: string;
  name: string;
  why: string;
  kind: "path" | "app" | "startup";
  /** The path, bundle id or label. */
  key: string;
}

const table = (name: string) => `
CREATE TABLE IF NOT EXISTS ${name} (series TEXT NOT NULL, at INTEGER NOT NULL, n INTEGER NOT NULL, value REAL NOT NULL, low REAL NOT NULL, high REAL NOT NULL, PRIMARY KEY (series, at)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS ${name}_at ON ${name} (at);`;

const SCHEMA = `
${table("basement_minutes")}
${table("basement_quarters")}
CREATE TABLE IF NOT EXISTS basement_found (n INTEGER PRIMARY KEY, source TEXT NOT NULL, at INTEGER NOT NULL, checkedAt INTEGER NOT NULL, hash TEXT NOT NULL, items TEXT NOT NULL, unavailable TEXT);
CREATE INDEX IF NOT EXISTS basement_found_source ON basement_found (source, n);
CREATE TABLE IF NOT EXISTS basement_changes (n INTEGER PRIMARY KEY, at INTEGER NOT NULL, source TEXT NOT NULL, kind TEXT NOT NULL, key TEXT NOT NULL, text TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS basement_kept (id TEXT PRIMARY KEY, data TEXT NOT NULL);
`;

type Kind = "minutes" | "quarters";

export class BasementStore {
  constructor(private store: Store) {
    store.database.run(SCHEMA);
  }

  private get db() {
    return this.store.database;
  }

  // ---- History

  /** Joins what the same minute already has, such as from before a restart. */
  addMinutes(buckets: Bucket[]) {
    const add = this.db.query(`INSERT INTO basement_minutes VALUES (?1, ?2, ?3, ?4, ?5, ?6)
      ON CONFLICT (series, at) DO UPDATE SET value = (value * n + excluded.value * excluded.n) / (n + excluded.n),
        low = min(low, excluded.low), high = max(high, excluded.high), n = n + excluded.n`);
    this.store.tx(() => {
      for (const { series, at, n, value, low, high } of buckets) add.run(series, at, n, value, low, high);
    });
  }

  /** Sums up every quarter that is over by `now` and has minutes, except those done before. */
  closeQuarters(now: number) {
    this.store.tx(() => {
      const last = (this.db.query("SELECT MAX(at) AS at FROM basement_quarters").get() as { at: number | null }).at;
      this.db
        .query(`INSERT OR REPLACE INTO basement_quarters
          SELECT series, at / ${QUARTER} * ${QUARTER}, SUM(n), SUM(value * n) / SUM(n), MIN(low), MAX(high) FROM basement_minutes WHERE at >= ? AND at < ? GROUP BY 1, 2`)
        // The last one once more: a restart may have stored it before its last minute.
        .run(last ?? 0, Math.floor(now / QUARTER) * QUARTER);
    });
  }

  buckets(kind: Kind, series: SeriesId, from: number, to: number): Bucket[] {
    return this.db.query(`SELECT * FROM basement_${kind} WHERE series = ? AND at >= ? AND at < ? ORDER BY at`).all(series, from, to) as Bucket[];
  }

  prune(now: number) {
    this.store.tx(() => {
      for (const kind of ["minutes", "quarters"] as const) this.db.query(`DELETE FROM basement_${kind} WHERE at < ?`).run(now - KEEP[kind]);
      this.db.query("DELETE FROM basement_changes WHERE at < ?").run(now - KEEP.found);
      this.db.query("DELETE FROM basement_found WHERE checkedAt < ? AND n NOT IN (SELECT MAX(n) FROM basement_found GROUP BY source)").run(now - KEEP.found);
    });
  }

  // ---- What was found on the Mac

  found(source: string): Found | null {
    const row = this.db.query("SELECT * FROM basement_found WHERE source = ? ORDER BY n DESC LIMIT 1").get(source) as (Omit<Found, "items"> & { items: string }) | null;
    return row && { at: row.at, checkedAt: row.checkedAt, unavailable: row.unavailable, items: JSON.parse(row.items) as Item[] };
  }

  /** A new version when the hash is another one. Otherwise the last is brought up to date. */
  putFound(source: string, hash: string, { checkedAt, items, unavailable }: Omit<Found, "at">, changes: Change[]): boolean {
    return this.store.tx(() => {
      const last = this.db.query("SELECT n, hash FROM basement_found WHERE source = ? ORDER BY n DESC LIMIT 1").get(source) as { n: number; hash: string } | null;
      if (last?.hash === hash) {
        this.db.query("UPDATE basement_found SET checkedAt = ?, items = ?, unavailable = ? WHERE n = ?").run(checkedAt, JSON.stringify(items), unavailable, last.n);
        return false;
      }
      this.db.query("INSERT INTO basement_found (source, at, checkedAt, hash, items, unavailable) VALUES (?, ?, ?, ?, ?, ?)").run(source, checkedAt, checkedAt, hash, JSON.stringify(items), unavailable);
      const add = this.db.query("INSERT INTO basement_changes (at, source, kind, key, text) VALUES (?, ?, ?, ?, ?)");
      for (const { at, source, kind, key, text } of changes) add.run(at, source, kind, key, text);
      return true;
    });
  }

  /** Newest first. */
  changes(limit: number): Change[] {
    return this.db.query("SELECT at, source, kind, key, text FROM basement_changes ORDER BY n DESC LIMIT ?").all(limit) as Change[];
  }

  // ---- The protected set

  kept(): Kept[] {
    return (this.db.query("SELECT data FROM basement_kept ORDER BY rowid").all() as { data: string }[]).map(({ data }) => JSON.parse(data) as Kept);
  }
  keep(entry: Kept) {
    this.store.tx(() => this.db.query("INSERT OR REPLACE INTO basement_kept VALUES (?, ?)").run(entry.id, JSON.stringify(entry)));
  }
  /** False when there was nothing with this id. */
  letGo(id: string): boolean {
    return this.store.tx(() => this.db.query("DELETE FROM basement_kept WHERE id = ?").run(id).changes > 0);
  }

  /** How something was when the basement first saw it. The first value given stays. */
  firstSeen<T>(what: string, value: T): T {
    const key = `basement:first:${what}`;
    const first = this.store.get<{ value: T }>(key);
    if (first) return first.value;
    this.store.set(key, { value });
    return value;
  }
}
