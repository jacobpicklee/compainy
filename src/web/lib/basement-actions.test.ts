import { expect, test } from "bun:test";
import { clean, flip, isJust, outcome, putBack, quit } from "./basement-actions.ts";
import { item, order } from "./basement-fixtures.ts";

test("an app is quit by its bundle id, anything else by its pid and when it started", () => {
  const process = { pid: 7, startedAt: 99, bundleId: "com.example.App" };
  expect(quit({ ...process, kind: "app" }, false)).toEqual({ action: "app_quit", params: { bundleId: "com.example.App" } });
  expect(quit({ ...process, kind: "app" }, true).action).toBe("app_force_quit");
  expect(quit({ ...process, kind: "process" }, true)).toEqual({ action: "process_signal", params: { pid: 7, startedAt: 99, sig: "KILL" } });
  expect(quit({ ...process, kind: "app", bundleId: null }, false)).toEqual({ action: "process_signal", params: { pid: 7, startedAt: 99, sig: "TERM" } });
});

test("cleaning names the chosen items, and leftovers go one by one", () => {
  const choices = ["a", "b", "c"].map((id) => ({ id, path: "", bytes: 1, lastUsed: null }));
  const kinds = [{ id: "homebrew_cache", pick: false, choices: [] }, { id: "steam_library", pick: true, choices }, { id: "app_leftovers", pick: true, choices }];
  expect(clean(kinds, new Set(["a", "c"])).map(({ params }) => params)).toEqual([
    { categoryIds: ["homebrew_cache"] },
    { categoryIds: ["steam_library"], itemIds: ["a", "c"] },
    { categoryIds: ["app_leftovers"], itemIds: ["a"] },
    { categoryIds: ["app_leftovers"], itemIds: ["c"] },
  ]);
  // Without items it would mean all of it.
  expect(clean([kinds[1]!], new Set())).toEqual([]);
});

test("a breaker does only what the server allows for its kind", () => {
  const agent = { id: "x", kind: "launch_agent" as const, on: true, root: false, orphan: false, protected: null };
  expect(flip(agent)).toEqual({ request: { action: "startup_disable", params: { label: "x", scope: "user_agent" } }, admin: false });
  expect(flip({ ...agent, kind: "login_item" })!.request.params).toEqual({ label: "x", scope: "login_item" });
  expect(flip({ ...agent, on: false })!.request).toEqual({ action: "startup_enable", params: { label: "x" } });
  const daemon = { ...agent, kind: "launch_daemon" as const, root: true };
  expect(flip({ ...daemon, orphan: true })).toEqual({ request: { action: "daemon_remove", params: { label: "x" } }, admin: true });
  expect([flip(daemon), flip({ ...agent, kind: "background_item" }), flip({ ...agent, protected: { reason: "", guardedId: "" } })]).toEqual([null, null, null]);
});

test("a password goes only with an order for exactly what was clicked", () => {
  const asked = [putBack({ id: "q" })];
  expect(asked).toEqual([{ action: "quarantine_restore", params: { quarantineId: "q" } }]);
  const mine = item({ action: "quarantine_restore" });
  expect(isJust(order({ items: [mine] }), asked)).toBe(true);
  expect(isJust(order({ items: [mine, item()] }), asked)).toBe(false);
  expect(isJust(order({ items: [item({ action: "daemon_remove" })] }), asked)).toBe(false);
});

test("knows what became of a click", () => {
  expect((["pending", "approved", "running", "done", "failed", "expired"] as const).map((state) => outcome({ state }))).toEqual(["waits", "running", "running", "done", "failed", "failed"]);
});
