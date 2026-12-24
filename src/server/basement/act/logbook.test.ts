import { afterEach, beforeEach, expect, test } from "bun:test";
import { rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { BASEMENT } from "../../../shared/basement.ts";
import { tempFolder } from "../../engine/testing.ts";
import { Store } from "../../store.ts";
import { type Entry, Logbook, shortened } from "./logbook.ts";
import { canonical, redact } from "./redact.ts";

const DAY = 24 * 60 * 60_000;
let folder: string, store: Store, now: number, book: Logbook;
beforeEach(() => {
  folder = tempFolder();
  store = new Store(folder);
  now = Date.now();
  book = new Logbook({ store, home: "/Users/owner", anchors: join(folder, "basement/anchors.log"), now: () => now });
});
afterEach(() => {
  store.close();
  rmSync(folder, { recursive: true });
});
const entry = (more: Partial<Entry> = {}): Entry => ({ kind: "tool", tool: "system_overview", tier: "T0", what: "Looked at the racks", decision: "read", by: "tech", result: "All normal", ...more });

test("secrets and the home folder don't get in", () => {
  expect(redact("password=hunter2 next", "")).toBe("password=[redacted] next");
  expect(redact("my password is hunter2", "")).toBe("my password is [redacted]");
  expect(redact("run x --token abc --password=def", "")).toBe("run x --token [redacted] --password=[redacted]");
  expect(redact("authorization: Bearer abcdefgh", "")).toBe("authorization: Bearer [redacted]");
  // Words in a sentence aren't values.
  expect(redact("The admin password was typed", "")).toBe("The admin password was typed");
  expect(redact("Turn off the token refresher", "")).toBe("Turn off the token refresher");
  expect(redact("/Users/o/x", "/Users/o")).toBe("~/x");
  expect(canonical({ z: 1, a: "/Users/owner/Library", token: "Bearer abcdefghijklmnop" }, "/Users/owner")).toBe('{"a":"~/Library","token":"Bearer [redacted]","z":1}');
  for (const secret of [`sk-ant-${"a".repeat(20)}`, `ghp_${"b".repeat(30)}`, "xoxb-123456789", `AKIA${"C".repeat(16)}`, "-----BEGIN PRIVATE KEY-----\nabc"]) expect(redact(`x ${secret}`, "")).toBe("x [redacted]");
  const row = book.write(entry({ what: "read /Users/owner/a, token: abc", params: { path: "/Users/owner/a" } }));
  expect(row.what).toBe("read ~/a, token: [redacted]");
});

test("rows of the same moment still have an order, can be paged through and searched", () => {
  const rows = [1, 2, 3, 4].map((n) => book.write(entry({ what: `Look ${n}`, tool: n === 2 ? "app_quit" : "inventory" })));
  expect(new Set(rows.map(({ at }) => at)).size).toBe(4);
  expect(book.read({ limit: 2 }).map(({ what }) => what)).toEqual(["Look 4", "Look 3"]);
  expect(book.read({ before: rows[2]!.at }).map(({ what }) => what)).toEqual(["Look 2", "Look 1"]);
  expect(book.read({ q: "app quit" }).map(({ id }) => id)).toEqual([rows[1]!.id]);
  expect(book.read({ q: "100%" })).toEqual([]);
  expect(store.events(BASEMENT, 0, 10).at(-1)!.body).toEqual({ type: "basement.audit", row: rows[3]! });
});

test("an undo is kept as it is, and used once", () => {
  const request = { action: "files_trash" as const, params: { paths: ["/Users/owner/x"] } };
  const row = book.write(entry({ kind: "action", undo: { label: "Put it back", until: 5, request } }));
  expect(row).toMatchObject({ undo: { label: "Put it back", until: 5 }, undone: false });
  expect(book.undoable(row.id)).toEqual({ row, request });
  book.undone(row.id);
  expect(book.row(row.id)!.undone).toBe(true);
  expect(book.verify()).toBeNull();
  expect(book.undoable("a99")).toBeNull();
});

test("nothing in it can be changed or taken out, and if it is, that shows", () => {
  for (let n = 0; n < 3; n++) book.write(entry({ params: { n }, more: { n } }));
  const db = store.database;
  expect(() => db.run("UPDATE basement_audit SET result = 'x' WHERE seq = 2")).toThrow("append-only");
  expect(() => db.run("DELETE FROM basement_audit WHERE seq = 2")).toThrow("append-only");
  expect(() => db.run("UPDATE basement_audit SET compacted = 1, params = NULL, more = NULL, result = 'x' WHERE seq = 2")).toThrow("append-only");
  expect(book.verify()).toBeNull();
  db.run("DROP TRIGGER basement_audit_fixed");
  db.run("UPDATE basement_audit SET result = 'x' WHERE seq = 2");
  expect(book.verify()).toContain("Row 2");
});

test("what was noted that day has to be there", () => {
  book.write(entry());
  book.tidy();
  expect(book.verify()).toBeNull();
  writeFileSync(join(folder, "basement/anchors.log"), `1 ${"0".repeat(64)}\n`);
  expect(book.verify()).toContain("noted that day");
  writeFileSync(join(folder, "basement/anchors.log"), `7 ${"0".repeat(64)}\n`);
  expect(book.verify()).toContain("missing");
});

test("old reads lose their details, and what is over a year old goes", () => {
  now -= 400 * DAY;
  book.write(entry());
  now += 360 * DAY;
  book.write(entry({ params: { a: 1 }, more: { b: 2 } }));
  book.write(entry({ kind: "action", tier: "T1", params: { a: 1 } }));
  now += 40 * DAY;
  book.tidy();
  expect(book.read().map(({ id }) => id)).toEqual(["a4", "a3", "a2"]);
  expect(store.database.query("SELECT params IS NULL AS gone FROM basement_audit WHERE seq < 4").all()).toEqual([{ gone: 1 }, { gone: 0 }]);
  expect(book.verify()).toBeNull();
});

test("of a long output the start and the end stay", () => {
  const long = shortened("a".repeat(5000) + "b".repeat(5000));
  expect(long).toMatch(/^a{4096}\n… 10000 characters, sha256 [0-9a-f]{64} …\nb{1024}$/);
});
