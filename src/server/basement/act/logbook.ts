// The logbook: every tool call and action, in a table that only grows. Each row carries a hash of
// itself and of the row before, so a change to an old one shows. Once a day the newest hash is
// written into a file next to the database, so that rewriting all of it shows, too.
import { createHash } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname } from "node:path";
import { AUDIT_PAGE, BASEMENT, type ActionRequest, type AuditRow, type Tier } from "../../../shared/basement.ts";
import type { Store } from "../../store.ts";
import { canonical, redact } from "./redact.ts";

const DAY = 24 * 60 * 60_000;
/** Reads keep their details this long, and every row stays for a year. */
const [KEEP_READS, KEEP] = [30 * DAY, 365 * DAY];
/** A program's output can be long: its start and its end say the most. */
const [HEAD, TAIL] = [4096, 1024];

const SCHEMA = `
CREATE TABLE IF NOT EXISTS basement_audit (
  seq INTEGER PRIMARY KEY, at INTEGER NOT NULL, kind TEXT NOT NULL,
  tool TEXT NOT NULL, tier TEXT NOT NULL, what TEXT NOT NULL, decision TEXT NOT NULL, by TEXT NOT NULL, result TEXT NOT NULL,
  actionHash TEXT, params TEXT, answer TEXT, more TEXT, undo TEXT,
  compacted INTEGER NOT NULL DEFAULT 0, slots INTEGER NOT NULL, digests BLOB NOT NULL, prev BLOB NOT NULL, hash BLOB NOT NULL);
CREATE INDEX IF NOT EXISTS basement_audit_at ON basement_audit (at);
CREATE TRIGGER IF NOT EXISTS basement_audit_kept BEFORE DELETE ON basement_audit WHEN OLD.at > unixepoch() * 1000 - ${KEEP - DAY}
  BEGIN SELECT RAISE(ABORT, 'The logbook is append-only.'); END;
CREATE TRIGGER IF NOT EXISTS basement_audit_fixed BEFORE UPDATE ON basement_audit
  WHEN NOT (OLD.compacted = 0 AND NEW.compacted = 1 AND NEW.params IS NULL AND NEW.more IS NULL
    AND (OLD.seq, OLD.at, OLD.kind, OLD.tool, OLD.tier, OLD.what, OLD.decision, OLD.by, OLD.result, OLD.slots, OLD.digests, OLD.prev, OLD.hash)
      IS (NEW.seq, NEW.at, NEW.kind, NEW.tool, NEW.tier, NEW.what, NEW.decision, NEW.by, NEW.result, NEW.slots, NEW.digests, NEW.prev, NEW.hash)
    AND OLD.actionHash IS NEW.actionHash AND OLD.answer IS NEW.answer AND OLD.undo IS NEW.undo)
  BEGIN SELECT RAISE(ABORT, 'The logbook is append-only.'); END;
CREATE TABLE IF NOT EXISTS basement_undos (auditId TEXT PRIMARY KEY, until INTEGER, used INTEGER NOT NULL DEFAULT 0, request TEXT NOT NULL);
`;

/** What each bit of `slots` stands for, in order. The row's own words are always there. */
const SLOTS = ["params", "words", "answer", "more", "undo"] as const;

export type Entry = Pick<AuditRow, "tool" | "tier" | "what" | "decision" | "by" | "result"> & {
  kind: "tool" | "action" | "refusal" | "order" | "password" | "setting" | "checkpoint";
  /** The policy's hash of the action. */
  actionHash?: string;
  params?: unknown;
  /** How the owner answered. */
  answer?: unknown;
  /** The rest of the result: numbers, commands, output. */
  more?: unknown;
  undo?: { label: string; until: number | null; request: ActionRequest } | null;
};

interface Row extends Omit<AuditRow, "id" | "undo" | "undone"> {
  seq: number;
  kind: string;
  actionHash: string | null;
  params: string | null;
  answer: string | null;
  more: string | null;
  undo: string | null;
  compacted: number;
  slots: number;
  digests: Uint8Array;
  prev: Uint8Array;
  hash: Uint8Array;
  /** From the undos, for showing. */
  until?: number | null;
  used?: number | null;
}

export interface Undoable {
  row: AuditRow;
  request: ActionRequest;
}

const sha = (...parts: (string | Uint8Array)[]) => parts.reduce((hash, part) => hash.update(part), createHash("sha256")).digest();
const digest = (name: string, text: string) => sha(name, "\0", text);
const words = ({ tool, tier, what, decision, by, result }: Pick<Row, "tool" | "tier" | "what" | "decision" | "by" | "result">) => canonical({ tool, tier, what, decision, by, result });
const big = (n: number) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64BE(BigInt(n));
  return bytes;
};
const chain = (prev: Uint8Array, { seq, at, kind, actionHash, slots, digests }: Pick<Row, "seq" | "at" | "kind" | "actionHash" | "slots" | "digests">) =>
  sha(prev, big(seq), big(at), kind, "\0", actionHash ? Buffer.from(actionHash, "hex") : new Uint8Array(32), new Uint8Array([slots]), digests);
const same = (a: Uint8Array, b: Uint8Array) => Buffer.from(a).equals(Buffer.from(b));

/** The start and the end of a long text, and how much there was. */
export const shortened = (text: string) => (text.length <= HEAD + TAIL ? text : `${text.slice(0, HEAD)}\n… ${text.length} characters, sha256 ${sha(text).toString("hex")} …\n${text.slice(-TAIL)}`);

export class Logbook {
  constructor(private options: { store: Store; /** The owner's home folder, which is written as "~". */ home: string; /** Where the daily hashes go. */ anchors: string; now: () => number }) {
    options.store.database.run(SCHEMA);
  }

  private get db() {
    return this.options.store.database;
  }

  /** Writes a row, and tells the room. Joins the transaction it is in. */
  write(entry: Entry): AuditRow {
    const { store, home, now } = this.options;
    return store.tx(() => {
      const last = this.db.query("SELECT seq, at, hash FROM basement_audit ORDER BY seq DESC LIMIT 1").get() as Pick<Row, "seq" | "at" | "hash"> | null;
      const shown = {
        tool: entry.tool, tier: entry.tier, decision: entry.decision, by: entry.by,
        what: redact(entry.what, home).slice(0, 1000),
        result: redact(entry.result, home).slice(0, 2000),
      };
      const json = (value: unknown) => (value === undefined || value === null ? null : canonical(value, home));
      const payloads = { params: json(entry.params), words: words(shown), answer: json(entry.answer), more: json(entry.more), undo: entry.undo ? json(entry.undo) : null };
      const present = SLOTS.filter((name) => payloads[name] !== null);
      const row = {
        seq: (last?.seq ?? 0) + 1,
        // Always later than the one before, because the room asks for what is older than a time.
        at: Math.max(now(), (last?.at ?? 0) + 1),
        kind: entry.kind,
        actionHash: entry.actionHash ?? null,
        slots: present.reduce((bits, name) => bits | (1 << SLOTS.indexOf(name)), 0),
        digests: Buffer.concat(present.map((name) => digest(name, payloads[name]!))),
      };
      const prev = last?.hash ?? new Uint8Array(32);
      this.db
        .query(`INSERT INTO basement_audit (seq, at, kind, tool, tier, what, decision, by, result, actionHash, params, answer, more, undo, slots, digests, prev, hash)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(row.seq, row.at, row.kind, shown.tool, shown.tier, shown.what, shown.decision, shown.by, shown.result, row.actionHash, payloads.params, payloads.answer, payloads.more, payloads.undo, row.slots, row.digests, prev, chain(prev, row));
      const id = `a${row.seq}`;
      // As it really is: the row's own copy has "~" in it, and maybe something taken out.
      if (entry.undo) this.db.query("INSERT INTO basement_undos (auditId, until, request) VALUES (?, ?, ?)").run(id, entry.undo.until, JSON.stringify(entry.undo.request));
      const written = this.row(id)!;
      store.emit(BASEMENT, { type: "basement.audit", row: written });
      return written;
    });
  }

  /** The newest first, all of them older than `before`. `q` is looked for in what the rows say. */
  read({ before, q, limit = AUDIT_PAGE }: { before?: number; q?: string; limit?: number } = {}): AuditRow[] {
    const like = q?.trim() ? `%${q.trim().replace(/[\\%_]/g, "\\$&")}%` : null;
    const rows = this.db
      .query(`${SELECT} WHERE (?1 IS NULL OR at < ?1) AND (?2 IS NULL OR (tool || ' ' || replace(tool, '_', ' ') || ' ' || what || ' ' || decision || ' ' || by || ' ' || result) LIKE ?2 ESCAPE '\\') ORDER BY seq DESC LIMIT ?3`)
      .all(before ?? null, like, limit) as Row[];
    return rows.map(shownRow);
  }

  row(id: string): AuditRow | null {
    const seq = /^a(\d{1,15})$/.exec(id)?.[1];
    const row = seq && (this.db.query(`${SELECT} WHERE seq = ?`).get(Number(seq)) as Row | null);
    return row ? shownRow(row) : null;
  }

  /** What undoes this row, whether or not it's still time for it. */
  undoable(id: string): Undoable | null {
    const row = this.row(id);
    const undo = this.db.query("SELECT request FROM basement_undos WHERE auditId = ?").get(id) as { request: string } | null;
    return row && undo && { row, request: JSON.parse(undo.request) as ActionRequest };
  }

  /** It was undone, so it can't be again. */
  undone(id: string) {
    this.options.store.tx(() => {
      this.db.query("UPDATE basement_undos SET used = 1 WHERE auditId = ?").run(id);
      const row = this.row(id);
      if (row) this.options.store.emit(BASEMENT, { type: "basement.audit", row });
    });
  }

  /** What is wrong with it, in words, or null. */
  verify(): string | null {
    const anchors = new Map(this.anchors());
    let prev: Uint8Array | null = null;
    for (const row of this.db.query("SELECT * FROM basement_audit ORDER BY seq").iterate() as Iterable<Row>) {
      const wrong = (why: string) => `Row ${row.seq} of the logbook ${why}.`;
      if (prev ? !same(row.prev, prev) : row.seq === 1 && row.prev.some((byte) => byte !== 0)) return wrong("doesn't follow the one before");
      if (!same(row.hash, chain(row.prev, row))) return wrong("was changed");
      const texts: Record<(typeof SLOTS)[number], string | null> = { ...row, words: words(row) };
      let at = 0;
      for (const [bit, name] of SLOTS.entries()) {
        const text = texts[name];
        if (!(row.slots & (1 << bit))) {
          if (text !== null) return wrong("has something in it that wasn't there");
          continue;
        }
        const kept = row.digests.subarray(at, (at += 32));
        if (text === null ? !row.compacted : !same(digest(name, text), kept)) return wrong("was changed");
      }
      const anchor = anchors.get(row.seq);
      if (anchor && anchor !== Buffer.from(row.hash).toString("hex")) return wrong("isn't the one that was noted that day");
      anchors.delete(row.seq);
      prev = row.hash;
    }
    const newest = (this.db.query("SELECT MAX(seq) AS seq FROM basement_audit").get() as { seq: number | null }).seq ?? 0;
    return [...anchors.keys()].some((seq) => seq > newest) ? "The newest rows of the logbook are missing." : null;
  }

  private anchors(): [number, string][] {
    const { anchors } = this.options;
    if (!existsSync(anchors)) return [];
    return readFileSync(anchors, "utf8").split("\n").flatMap((line) => {
      const [seq, hash] = line.split(" ");
      return seq && hash ? [[Number(seq), hash] as [number, string]] : [];
    });
  }

  /** Notes the newest hash, and lets go of what is old enough. Once a day. */
  tidy() {
    const { store, anchors, now } = this.options;
    const last = this.db.query("SELECT seq, hash FROM basement_audit ORDER BY seq DESC LIMIT 1").get() as Pick<Row, "seq" | "hash"> | null;
    if (last) {
      mkdirSync(dirname(anchors), { recursive: true, mode: 0o700 });
      appendFileSync(anchors, `${last.seq} ${Buffer.from(last.hash).toString("hex")}\n`, { mode: 0o600 });
    }
    store.tx(() => {
      this.db.query("UPDATE basement_audit SET compacted = 1, params = NULL, more = NULL WHERE compacted = 0 AND tier = 'T0' AND at < ?").run(now() - KEEP_READS);
      const old = this.db.query("SELECT seq, hash FROM basement_audit WHERE at < ? ORDER BY seq DESC LIMIT 1").get(now() - KEEP) as Pick<Row, "seq" | "hash"> | null;
      if (!old) return;
      // First says how far it went, so what is missing at the start is known to be meant.
      this.write({ kind: "checkpoint", tool: "logbook", tier: "T0", what: "Let go of rows older than a year", decision: "allowed", by: "basement", result: `Up to row ${old.seq}`, more: { through: old.seq, hash: Buffer.from(old.hash).toString("hex") } });
      this.db.query("DELETE FROM basement_undos WHERE CAST(substr(auditId, 2) AS INTEGER) <= ?").run(old.seq);
      this.db.query("DELETE FROM basement_audit WHERE seq <= ?").run(old.seq);
    });
  }
}

const SELECT = "SELECT basement_audit.*, basement_undos.until, basement_undos.used FROM basement_audit LEFT JOIN basement_undos ON auditId = 'a' || seq";
const shownRow = ({ seq, at, tool, tier, what, decision, by, result, undo, until = null, used }: Row): AuditRow => ({
  id: `a${seq}`, at, tool, tier, what, decision, by, result,
  undo: undo ? { label: (JSON.parse(undo) as { label: string }).label, until } : null,
  undone: Boolean(used),
});
