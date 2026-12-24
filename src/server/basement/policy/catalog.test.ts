import { expect, test } from "bun:test";
import type { Action } from "../../../shared/basement.ts";
import { ACTIONS, entryOf, isAction, needsAdmin, paramNames, prepare, removes } from "./catalog.ts";
import { decide } from "./decide.ts";
import { EXAMPLES, HASH, HOME, nothing, NOW, ready, state, tech } from "./fixture.ts";

const { env } = state();
const why = (action: string, params: unknown) => {
  const result = prepare({ action: action as Action, params: params as Record<string, unknown> }, env);
  return "code" in result ? result.why : null;
};

test("every action takes its example and knows its own parameters", () => {
  expect(ACTIONS.toSorted()).toEqual((Object.keys(EXAMPLES) as Action[]).toSorted());
  for (const action of ACTIONS) {
    expect(ready(action).hash).toMatch(HASH);
    for (const pin of entryOf(action).pins) expect(paramNames(action)).toContain(pin);
  }
});

test("only these need the admin password, and only these remove something", () => {
  expect(ACTIONS.filter((action) => needsAdmin(action))).toEqual(["daemon_remove", "leftovers_quarantine", "snapshot_delete", "kill_root_process", "quarantine_restore", "dns_flush", "btm_dump"]);
  expect(ACTIONS.filter(removes)).toEqual(["storage_clean", "files_trash", "leftovers_quarantine"]);
});

test("the same action has the same hash, however it's written", () => {
  const params = { pid: 812, startedAt: NOW, sig: "TERM" };
  const one = ready("process_signal", params);
  expect(ready("process_signal", { sig: "TERM", startedAt: NOW, pid: 812 }).hash).toBe(one.hash);
  expect(ready("process_signal", { ...params, sig: "KILL" }).hash).not.toBe(one.hash);
  expect(ready("kill_root_process", params).hash).not.toBe(one.hash);
  expect(ready("process_signal", one.params).hash).toBe(one.hash);
  expect(ready("files_trash", { paths: ["~/a"] }).hash).toBe(ready("files_trash", { paths: [`${HOME}/a`] }).hash);
  expect(ready("app_quit", { bundleId: "com.a.b", timeoutS: 10 }).hash).toBe(ready("app_quit", { bundleId: "com.a.b" }).hash);
  expect(ready("storage_clean", { categoryIds: ["user_caches"], itemIds: [] }).params).toEqual({ categoryIds: ["user_caches"] });
});

const put = (more: object) => ({ items: [{ original: "~/a", trashPath: "~/.Trash/a", dev: 1, ino: 2, ...more }] });
test.each<[string, unknown, string]>([
  ["app_quit", {}, "bundleId"],
  ["app_quit", null, "expected object"],
  ["app_quit", undefined, "expected object"],
  ["app_quit", ["com.a.b"], "expected object"],
  ["app_quit", { bundleId: "-bad" }, "bundle id"],
  ["app_quit", { bundleId: "com.a.b\n" }, "bundle id"],
  ["app_quit", { bundleId: "com.a.b", timeoutS: 31 }, "timeoutS"],
  ["app_quit", { bundleId: "com.a.b", timeoutS: 5.5 }, "timeoutS"],
  ["app_quit", { bundleId: "com.a.b", BUNDLEID: "com.c.d" }, "Unrecognized"],
  ["app_quit", { bundleId: "com.a.b", tier: "T0" }, "Unrecognized"],
  ["app_quit", { bundleId: "com.a.b", x: "y".repeat(70_000) }, "too much"],
  ["app_quit", { bundleId: 1n }, "plain data"],
  ["process_signal", { pid: 1, startedAt: NOW, sig: "TERM" }, "pid 0 and 1"],
  ["process_signal", { pid: 812.5, startedAt: NOW, sig: "TERM" }, "pid"],
  ["process_signal", { pid: 812, startedAt: "yesterday", sig: "TERM" }, "whole milliseconds"],
  ["process_signal", { pid: 812, startedAt: NOW, sig: "HUP" }, "sig"],
  ["files_trash", { paths: [] }, "paths"],
  ["files_trash", { paths: ["~/Downloads/a\u202egpj.exe"] }, "invisible"],
  ["files_trash", { paths: ["~/Downloads/a\u200bb"] }, "invisible"],
  ["files_trash", { paths: ["~/Downloads/a\u0007b"] }, "invisible"],
  ["files_trash", { paths: ["~/Downloads/a\nb"] }, "invisible"],
  ["files_trash", { paths: ["~/Downloads/a\ud800b"] }, "invisible"],
  ["files_trash", { paths: ["~/Downloads/../.ssh/id"] }, "“..”"],
  ["files_trash", { paths: ["Downloads/a"] }, "starts with"],
  ["files_trash", { paths: ["~other/a"] }, "starts with"],
  ["files_trash", { paths: ["~/Downloads//a"] }, "empty part"],
  ["files_trash", { paths: ["~/Downloads/./a"] }, "empty part"],
  ["files_trash", { paths: ["~/Downloads/a/"] }, "no slash at the end"],
  ["files_trash", { paths: ["/"] }, "2 to 1024"],
  ["files_trash", { paths: [`/${"a".repeat(1024)}`] }, "2 to 1024"],
  ["files_trash", { paths: ["~/x", `${HOME}/X`] }, "twice"],
  ["files_trash", { paths: ["~/.Trash/a"] }, "in the Trash already"],
  ["files_trash", { paths: ["~/library"] }, "too much"],
  ["storage_clean", { categoryIds: ["trash"] }, "the owner's to empty"],
  ["storage_clean", { categoryIds: ["apfs_snapshots"] }, "snapshot_delete"],
  ["storage_clean", { categoryIds: ["mail_attachments"] }, "only counted"],
  ["storage_clean", { categoryIds: ["system_data"] }, "only counted"],
  ["storage_clean", { categoryIds: ["only_counted"] }, "never cleaned"],
  ["storage_clean", { categoryIds: ["constructor"] }, "no kind of storage"],
  ["storage_clean", { categoryIds: ["__proto__"] }, "isn't a kind"],
  ["storage_clean", { categoryIds: ["user_caches", "user_caches"] }, "twice"],
  ["storage_clean", { categoryIds: ["user_caches"], itemIds: ["x"] }, "storage item"],
  ["storage_clean", { categoryIds: ["user_caches"], itemIds: ["it_00000001", "it_00000001"] }, "twice"],
  ["storage_clean", { categoryIds: ["large_old_files"] }, "one by one"],
  ["storage_clean", { categoryIds: ["app_leftovers"], itemIds: ["it_0000abcd", "it_0000abce"] }, "one at a time"],
  ["storage_clean", { categoryIds: ["app_leftovers", "user_caches"], itemIds: ["it_0000abcd"] }, "one at a time"],
  ["startup_disable", { label: "a.b", scope: "global_daemon" }, "scope"],
  ["startup_enable", { label: "a.b", quarantineId: "q1" }, "in the cage"],
  ["files_put_back", { items: [] }, "items"],
  ["files_put_back", put({ trashPath: "~/Documents/a" }), "only things in the Trash"],
  ["files_put_back", put({ trashPath: "~/.Trash" }), "only things in the Trash"],
  ["files_put_back", put({ trashPath: "/Volumes/X/.Trashes/501" }), "only things in the Trash"],
  ["files_put_back", put({ original: "~/.Trash/b" }), "is in the Trash"],
  ["files_put_back", put({ original: "x/a" }), "starts with"],
  ["files_put_back", put({ ino: 0 }), "ino"],
  ["files_put_back", put({ x: 1 }), "Unrecognized"],
  ["daemon_remove", { label: "ab" }, "label"],
  ["daemon_remove", { label: "com.Apple.mDNSResponder" }, "Apple's own"],
  ["leftovers_quarantine", { paths: ["/Library/Application Support"] }, "in one of the folders"],
  ["leftovers_quarantine", { paths: ["/Library/Keychains/x"] }, "in one of the folders"],
  ["leftovers_quarantine", { paths: ["~/Library/Caches/x"] }, "in one of the folders"],
  ["leftovers_quarantine", { paths: ["/Library/Caches/../Keychains/x"] }, "“..”"],
  ["snapshot_delete", { name: "/" }, "A disk is never accepted"],
  ["snapshot_delete", { name: "com.apple.TimeMachine.latest" }, "one snapshot"],
  ["kill_root_process", { pid: 812, startedAt: 0, sig: "TERM" }, "startedAt"],
  ["quarantine_restore", { quarantineId: "q_20261220T120000Z_0a1b2c3d", item: -1 }, "item"],
  ["dns_flush", { anything: 1 }, "Unrecognized"],
  ["rm", {}, "no action called “rm”"],
  ["constructor", {}, "no action called"],
])("%s refuses %j", (action, params, part) => {
  expect(why(action, params)).toContain(part);
});

test("other good parameters", () => {
  expect(why("files_put_back", put({ trashPath: "/Volumes/X/.Trashes/501/a" }))).toBeNull();
  expect(why("startup_enable", { label: "a.b", quarantineId: "q_20261220T120000Z_0a1b2c3d" })).toBeNull();
  expect(isAction("toString")).toBe(false);
  expect(isAction(3)).toBe(false);
});

test("what is found on the Mac can make it wrong", () => {
  const detail = (action: Action, found: object) => decide({ action, params: EXAMPLES[action].params }, { ...nothing, ...found }, tech, state()).why;
  const process = (exe: string) => [{ kind: "process" as const, pid: 813, exe }];
  expect(detail("process_signal", { rootOwned: true })).toContain("kill_root_process");
  expect(detail("kill_root_process", {})).toContain("process_signal");
  expect(detail("kill_root_process", { rootOwned: true, partOfMacos: true })).toContain("macOS's own");
  expect(detail("kill_root_process", { rootOwned: true, targets: process("/usr/libexec/syspolicyd") })).toContain("macOS's own");
  expect(detail("kill_root_process", { rootOwned: true, targets: process("/Library/PrivilegedHelperTools/x") })).toContain("admin password");
  expect(detail("daemon_remove", {})).toContain("may still be installed");
  expect(detail("leftovers_quarantine", {})).toContain("may still be installed");
  expect(detail("leftovers_quarantine", { orphan: true, targets: [{ kind: "path", path: "/System/Library/x" }] })).toContain("through a link");
  expect(detail("files_trash", { targets: [{ kind: "path", path: `${HOME}/Documents` }] })).toContain("too much");
});
