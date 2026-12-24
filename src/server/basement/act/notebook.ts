// The tech's notebook: lasting facts about this Mac and the owner's wishes. The tech reads it at
// the start of every conversation, so what gets in is kept short, and never holds a secret.
import type { NoteEntry } from "../../../shared/basement.ts";
import { Refusal } from "../../errors.ts";
import { clean } from "../policy/index.ts";
import { newId, type Records } from "./records.ts";
import type { Tables } from "./tables.ts";

const [MAX_TEXT, MAX_ENTRIES, MAX_BYTES] = [600, 200, 32 * 1024];
const SECRET = /(password|passwd|secret|token|api[_-]?key|authorization|bearer)\s*[=:]\s*\S+|[A-Za-z0-9+/=_-]{32,}|sk-ant-|gh[pousr]_|xox[abpr]-|-----BEGIN/i;
const same = (text: string) => text.trim().toLowerCase();

export class Notebook {
  constructor(private options: { tables: Tables; records: Records; now: () => number }) {}

  /** The oldest first. */
  all = (): NoteEntry[] => this.options.tables.list("note");

  private entry(id: string): NoteEntry {
    const entry = this.options.tables.get("note", id);
    if (!entry) throw new Refusal("That isn't in the notebook any more.", 404);
    return entry;
  }

  private save(entry: NoteEntry): NoteEntry {
    const { tables, records } = this.options;
    tables.store.tx(() => {
      tables.set("note", entry);
      records.emit({ type: "basement.note", entry });
    });
    return entry;
  }

  /** The text as it goes in, or why it can't. */
  private checked(text: string, by: NoteEntry["by"], replaces?: string): string {
    if ([...text.trim()].length > MAX_TEXT) throw new Refusal(`An entry has at most ${MAX_TEXT} characters.`, 400);
    if ([...text.trim()].length < 3) throw new Refusal("That's too short to be of use.", 400);
    if (by === "tech" && SECRET.test(text)) throw new Refusal("That looks like it has a password or a key in it, and those never go into the notebook.", 400);
    const safe = clean(text.trim(), MAX_TEXT + 100);
    const others = this.all().filter(({ id }) => id !== replaces);
    if (others.length >= MAX_ENTRIES) throw new Refusal(`The notebook is full: it has ${MAX_ENTRIES} entries. Remove one first.`);
    if (others.reduce((sum, one) => sum + Buffer.byteLength(one.text), Buffer.byteLength(safe)) > MAX_BYTES) throw new Refusal("The notebook is full. Remove or shorten something first.");
    return safe;
  }

  /** What is in there already isn't added again: then `added` is false and it's the old entry. */
  add(text: string, by: NoteEntry["by"]): { entry: NoteEntry; added: boolean } {
    const safe = this.checked(text, by);
    const old = this.all().find((one) => same(one.text) === same(safe));
    if (old) return { entry: old, added: false };
    return { entry: this.save({ id: newId("note"), text: safe, by, reviewed: by === "you", at: this.options.now() }), added: true };
  }

  /** The owner may change any entry, and it counts as looked at. The tech only their own, which then has to be looked at again. */
  change(id: string, { text, reviewed }: { text?: string; reviewed?: true }, by: NoteEntry["by"]): NoteEntry {
    const entry = this.mine(id, by);
    return this.save({
      ...entry,
      ...(text !== undefined && { text: this.checked(text, by, id), at: this.options.now() }),
      reviewed: by === "you" ? text !== undefined || reviewed || entry.reviewed : false,
    });
  }

  remove(id: string, by: NoteEntry["by"]) {
    this.mine(id, by);
    const { tables, records } = this.options;
    tables.store.tx(() => {
      tables.remove("note", id);
      records.emit({ type: "basement.noteRemoved", entryId: id });
    });
  }

  private mine(id: string, by: NoteEntry["by"]): NoteEntry {
    const entry = this.entry(id);
    if (by === "tech" && entry.by === "you") throw new Refusal("That entry was written by the owner; you can't change it.", 403);
    return entry;
  }

  /** For the tech: the owner's first, each newest first. */
  read({ q = "", limit = 20 }: { q?: string; limit?: number } = {}): NoteEntry[] {
    return this.all()
      .filter(({ text }) => same(text).includes(same(q)))
      .sort((a, b) => Number(b.by === "you") - Number(a.by === "you") || b.at - a.at)
      .slice(0, Math.min(50, Math.max(1, limit)));
  }
}
