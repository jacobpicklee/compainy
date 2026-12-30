import { expect, test } from "bun:test";
import { KEY_PROTOCOL, SOCKET_PROTOCOL } from "../../shared/auth.ts";
import { access, keyFrom } from "./access.ts";
import { parseDiff } from "./diff.ts";
import { parsePath, urls } from "./router.tsx";
import { duration, jobName, toLines } from "./text.ts";

test("reads one path per line and keeps spaces inside paths", () => {
  expect(toLines("/Volumes/Work Drive/assets\r\n\n  ~/My Cache  \n")).toEqual(["/Volumes/Work Drive/assets", "~/My Cache"]);
});

test("describes turns in plain words", () => {
  expect([4_000, 95_000, 59.6 * 60_000, 125 * 60_000].map(duration)).toEqual(["4 s", "2 min", "1 h 0 min", "2 h 5 min"]);
  expect([jobName("dev.fix"), jobName("infosec.check"), jobName("uiux.mockup"), jobName("architect.answer"), jobName("new.job")]).toEqual(["Fixing what was found", "Checking the security", "Making a mock-up", "Answering a question", "new.job"]);
});

test("every address leads back to its screen", () => {
  expect(parsePath("/")).toEqual({ page: "companies" });
  expect(parsePath("/settings")).toEqual({ page: "settings" });
  expect(parsePath(urls.company("a/b"))).toEqual({ page: "company", companyId: "a/b" });
  expect(parsePath(urls.companySettings("co"))).toEqual({ page: "company-settings", companyId: "co" });
  expect(parsePath(urls.card("co", 12))).toEqual({ page: "card", companyId: "co", number: 12 });
  expect(parsePath("/new")).toEqual({ page: "new-company" });
  expect(parsePath(urls.basement())).toEqual({ page: "basement", thing: null });
  expect(parsePath(urls.basement("cage"))).toEqual({ page: "basement", thing: "cage" });
  expect(parsePath(urls.suite())).toEqual({ page: "suite", thing: null });
  expect(parsePath(urls.suite("mirror"))).toEqual({ page: "suite", thing: "mirror" });
  expect(parsePath(urls.send())).toEqual({ page: "suite", thing: "send" });
  expect(parsePath(urls.send("a/b"))).toEqual({ page: "suite", thing: "send", to: "a/b" });
  expect(parsePath(urls.thing("co", "tray"))).toEqual({ page: "thing", companyId: "co", thing: "tray" });
  expect(parsePath(urls.person("co", "a/1"))).toEqual({ page: "person", companyId: "co", agentId: "a/1" });
  for (const path of ["/nope", "/suite/nope", "/suite/tray/1", "/suite/send/co/1", "/new/one", "/companies/co/people", "/companies/co/cellar", "/companies/co/ideas", "/companies", "/companies/co/cards/x", "/companies/co/cards/1/2", "/companies/%zz"])
    expect(parsePath(path)).toEqual({ page: "missing" });
});

test("finds the key in a link or on its own", () => {
  const key = "aB3-_".repeat(9).slice(0, 43);
  for (const text of [key, ` ${key}\n`, `#key=${key}`, `http://127.0.0.1:4600/#key=${key}`]) expect(keyFrom(text)).toBe(key);
  for (const text of ["", "hello", "http://127.0.0.1:4600/", `#key=${key}x`, "#other=1"]) expect(keyFrom(text)).toBeNull();
});

test("locks when the key stops working, but not over an answer about an older key", () => {
  const [old, next] = ["o".repeat(43), "n".repeat(43)];
  access.useKey(old);
  access.answered(old, false);
  expect(access.isLocked()).toBe(true);
  access.useKey(next);
  expect(access.isLocked()).toBe(false);
  access.answered(old, false);
  expect(access.isLocked()).toBe(false);
  expect(access.socketProtocols()).toEqual([SOCKET_PROTOCOL, KEY_PROTOCOL + next]);
});

test("splits a diff into files and counts only real changes", () => {
  const files = parseDiff(
    `diff --git a/a.md b/a.md\n--- a/a.md\n+++ b/a.md\n@@ -1,2 +1,2 @@\n same\n--- was a rule\n+++ plus\n` +
      `diff --git a/old.ts b/new.ts\nsimilarity index 100%\nrename from old.ts\nrename to new.ts\n` +
      `diff --git a/x.png b/x.png\nnew file mode 100644\nBinary files /dev/null and b/x.png differ\n`,
  );
  expect(files.map(({ name, note, added, removed }) => [name, note, added, removed])).toEqual([
    ["a.md", null, 1, 1],
    ["new.ts", "renamed from old.ts", 0, 0],
    ["x.png", "new file, not text", 0, 0],
  ]);
  expect(files[0]?.lines.map((line) => line.kind)).toEqual(["hunk", "same", "remove", "add"]);
  expect(parseDiff("")).toEqual([]);
});

test("the basement has no other addresses, and the red button isn't one", () => {
  for (const path of ["/basement/stop", "/basement/nonsense", "/basement/cage/1"]) expect(parsePath(path)).toEqual({ page: "missing" });
});
