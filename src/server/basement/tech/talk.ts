// The conversation as it's kept, and what the tech still has to answer.
import type { Said } from "../../../shared/basement.ts";
import type { Store } from "../../store.ts";
import { KEEP_NEWS, KEEP_SAID } from "./limits.ts";
import type { News } from "./prompt.ts";

interface Kept {
  session: string | null;
  /** What the owner said that has no answer yet. */
  messages: Said[];
  /** How work orders went. Only those that `wake` are worth a turn of their own. */
  news: (News & { wakes: boolean })[];
  /** Work orders that ran longer than the turn that asked for them. */
  following: string[];
  /** Turns that ended without an answer. */
  failures: number;
  notBefore: number;
  /** What those already did, so that it isn't done twice. */
  done: string[];
  /** What the owner was told that he waits for. */
  held: string | null;
  wasStopped: boolean;
}

const KEY = "basement.talk";
const EMPTY: Kept = { session: null, messages: [], news: [], following: [], failures: 0, notBefore: 0, done: [], held: null, wasStopped: false };

export class Talk {
  constructor(private store: Store) {
    store.database.run("CREATE TABLE IF NOT EXISTS basement_said (n INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL, data TEXT NOT NULL)");
  }

  get kept(): Kept {
    return { ...EMPTY, ...this.store.get<Partial<Kept>>(KEY) };
  }
  change(change: Partial<Kept>) {
    const next = { ...this.kept, ...change };
    this.store.set(KEY, { ...next, news: next.news.slice(-KEEP_NEWS) });
  }

  /** The oldest first. */
  said = (): Said[] => (this.store.database.query("SELECT data FROM basement_said ORDER BY n").all() as { data: string }[]).map(({ data }) => JSON.parse(data) as Said);

  add(said: Said) {
    const { database } = this.store;
    this.store.tx(() => {
      database.query("INSERT INTO basement_said (id, data) VALUES (?, ?)").run(said.id, JSON.stringify(said));
      database.query("DELETE FROM basement_said WHERE n <= (SELECT n FROM basement_said ORDER BY n DESC LIMIT 1 OFFSET ?)").run(KEEP_SAID);
    });
  }

  /** Starts over. How work orders went is still news. */
  clear() {
    const { news, following } = this.kept;
    this.store.tx(() => {
      this.store.database.run("DELETE FROM basement_said");
      this.store.set(KEY, { ...EMPTY, news, following });
    });
  }
}
