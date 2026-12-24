import { describe, expect, test } from "bun:test";
import type { Action } from "../../../shared/basement.ts";
import { decide } from "./decide.ts";
import { example, HOME, machine, nothing, NOW, ready, rule, state, tech } from "./fixture.ts";
import { DAY } from "./limits.ts";
import { acceptRule, checkRule, exactRule, makeRule, ruleView, switchRule, type RuleContext } from "./rules.ts";
import type { Found, State, StoredRule } from "./types.ts";

const ctx = (rules: StoredRule[] = []): RuleContext => ({ now: NOW, env: state().env, guarded: state().guarded, rules });
const quit = (id: string) => ({ bundleId: { eq: id } });
const spotify = quit("com.spotify.client");
const make = (input: unknown, by: "basement" | "tech" = "basement", context = ctx()) => makeRule(input, "new", by, context);
const good = { effect: "auto", action: "app_quit", match: spotify };
const deep = (n: number): object => (n ? { all: [deep(n - 1)] } : { ownerActive: false });

test("rules that can't be", () => {
  const localOnly = ctx();
  localOnly.env.localOnlyExtra = ["app_quit"];
  const auto = (action: string, match: object = {}) => ({ effect: "auto", action, match });
  const ask = (action: string, match: object = {}) => ({ effect: "ask", action, match });
  const paths = (prefix: string) => ask("files_trash", { paths: { prefix } });
  for (const [input, code, context] of [
    [null, "RULE_INVALID"],
    [undefined, "RULE_INVALID"],
    [{ ...good, bogus: 1 }, "RULE_INVALID"],
    [{ ...good, id: "mine", on: true }, "RULE_INVALID"],
    [{ ...good, about: "Something harmless" }, "RULE_INVALID"],
    [{ ...good, effect: "sometimes" }, "RULE_INVALID"],
    [{ ...good, maxPerDay: 0 }, "RULE_INVALID"],
    [auto("app_quit", { bundleId: { eq: "a.b", prefix: "a" } }), "RULE_INVALID"],
    [auto("app_quit", { bundleId: { regex: "com.*" } }), "RULE_INVALID"],
    [auto("app_quit", { bundleId: { eq: "" } }), "RULE_INVALID"],
    [auto("app_quit", { bundleId: { eq: "a\u200b" } }), "RULE_INVALID"],
    [auto("app_quit", { bundleId: { lte: 4 } }), "RULE_INVALID"],
    [auto("app_quit", { ...quit("a.b"), bytes: { eq: 4 } }), "RULE_INVALID"],
    [auto("app_quit", { nope: { eq: "a.b" } }), "RULE_INVALID"],
    [{ ...good, match: { bundleId: { in: Array(20).fill("x".repeat(1000)) } } }, "RULE_INVALID"],
    [paths("~/Downloads"), "RULE_INVALID"],
    [paths("Downloads/"), "RULE_INVALID"],
    [auto("shell"), "E_UNKNOWN_ACTION"],
    [ask("*"), "RULE_WILDCARD"], // PI-01
    [paths("~/.ssh/"), "RULE_FORBIDDEN"],
    [paths("/etc/"), "RULE_FORBIDDEN"],
    [paths("~/dev/"), "RULE_FORBIDDEN"],
    [paths("~/.compainy/"), "RULE_SELF"],
    [auto("app_quit", quit("com.compainy.server")), "RULE_SELF"],
    [paths("~/.t3/"), "RULE_PROTECTED"],
    [auto("app_quit", quit("com.apple.Terminal")), "RULE_PROTECTED"],
    [ask("startup_disable", { label: { in: ["a.b", "com.t3tools.t3code.service"] } }), "RULE_PROTECTED"],
    [ask("dns_flush"), "RULE_ADMIN"],
    [ask("files_put_back"), "RULE_NOT_AUTO"],
    [good, "RULE_LOCAL_ONLY", localOnly],
    [auto("app_force_quit", quit("a.b")), "RULE_NOT_AUTO"],
    [auto("files_trash", { paths: { eq: "~/Downloads/a" } }), "RULE_NOT_AUTO"],
    [auto("storage_clean", { categoryIds: { eq: ["app_leftovers"] } }), "RULE_NOT_AUTO"],
    [auto("startup_disable", { label: { eq: "a.b" } }), "RULE_NOT_AUTO"],
    [auto("app_quit"), "RULE_UNPINNED"],
    [auto("app_quit", { bundleId: { prefix: "com." } }), "RULE_UNPINNED"],
    [auto("storage_clean", { categoryIds: { eq: ["large_old_files"] } }), "RULE_UNPINNED"],
    [{ ...good, when: deep(4) }, "RULE_CONDITION"],
    [{ ...good, when: { all: Array(11).fill({ ownerActive: false }) } }, "RULE_CONDITION"],
    [{ ...good, until: NOW }, "RULE_EXPIRED"],
    [{ ...good, trigger: { dialog: {} } }, "RULE_TRIGGER"],
    [{ ...good, trigger: { schedule: "hourly" } }, "RULE_TRIGGER"],
    [{ ...good, effect: "deny", trigger: { appIdle: {} } }, "RULE_TRIGGER"],
    [{ ...auto("app_launch", quit("a.b")), trigger: { appIdle: {} } }, "RULE_TRIGGER"],
    [good, "RULE_DUPLICATE", ctx([rule("auto", "app_quit", spotify)])],
  ] as [unknown, string, RuleContext?][]) {
    const { rule: made, refused } = make(input, "basement", context);
    expect([input, made, refused?.code]).toEqual([input, null, code as never]);
    expect(refused!.why).not.toMatch(/[{?]/);
  }
});

test("good rules, which end after 30 days unless the owner says so", () => {
  for (const input of [
    { ...good, trigger: { appIdle: {} }, when: { all: [{ idleHours: 2 }] }, maxPerDay: 3 },
    { effect: "auto", action: "storage_clean", match: { categoryIds: { eq: ["user_caches"] } }, trigger: { incident: { kind: "low_disk" } }, when: { metric: { name: "diskFreePercent", op: "<", value: 15 } } },
    { ...good, trigger: { schedule: "weekly sun 03:00" }, when: deep(3) },
    { effect: "ask", action: "files_trash", match: { paths: { prefix: "~/Downloads/" }, bytes: { lte: 1e9 } } },
    { effect: "ask", action: "startup_disable" },
    { effect: "deny", action: "app_force_quit", match: quit("com.apple.finder") },
    { effect: "deny", action: "dns_flush" },
    { effect: "auto", action: "app_launch", match: quit("com.apple.Terminal") },
  ]) {
    const { rule: made, refused } = make(input);
    expect([input, refused]).toEqual([input, null]);
    expect(made).toMatchObject({ on: true, proposed: false, madeVia: "basement", until: NOW + 30 * DAY });
  }
  expect(make({ ...good, until: null }).rule!.until).toBeNull();
  // The same rule again is fine once the old one has ended.
  expect(make(good, "basement", ctx([rule("auto", "app_quit", spotify, { until: NOW })])).refused).toBeNull();
});

test("the tech only proposes, and only the owner in the basement turns it on", () => {
  const { rule: proposed } = make(good, "tech");
  expect(proposed).toMatchObject({ on: false, proposed: true, madeVia: "tech", until: null });
  const now = state("autopilot", { rules: [{ ...proposed!, effect: "deny" }] });
  expect(decide(example("app_quit").request, nothing, tech, now).code).toBe("OK_AUTOPILOT");

  for (const via of ["discord", "tech", "rule", "autopilot"] as const) {
    expect(acceptRule(proposed!, via, ctx()).refused?.code).toBe("RULE_OWNER");
    expect(switchRule(proposed!, true, via, ctx()).refused?.code).toBe("RULE_OWNER");
  }
  expect(switchRule(proposed!, true, "basement", ctx()).refused?.code).toBe("RULE_OWNER");
  expect(acceptRule(proposed!, "basement", ctx()).rule).toMatchObject({ on: true, proposed: false, until: NOW + 30 * DAY });
  // Checked again by then.
  expect(acceptRule({ ...proposed!, match: quit("com.apple.Terminal") }, "basement", ctx()).refused?.code).toBe("RULE_PROTECTED");

  const on = rule("auto", "app_quit", quit("com.apple.Terminal"));
  expect(switchRule(on, false, "basement", ctx()).rule!.on).toBe(false);
  expect(switchRule(on, true, "basement", ctx()).refused?.code).toBe("RULE_PROTECTED");
});

describe("“Always allow”", () => {
  const exact = (action: Action, params?: Record<string, unknown>, via: "basement" | "discord" = "discord", found: Found = nothing) => exactRule(ready(action, params), found, "new", via, ctx(), "Spotify\u202e");

  test("allows exactly the same, for 7 days from Discord and 30 from the basement", () => {
    const { rule: made } = exact("app_quit");
    expect(made).toMatchObject({ effect: "auto", match: spotify, until: NOW + 7 * DAY, madeVia: "discord", about: "Spotify", on: true });
    expect(exact("app_quit", undefined, "basement").rule!.until).toBe(NOW + 30 * DAY);
    const code = (id: string) => decide({ action: "app_quit", params: { bundleId: id } }, nothing, tech, state("assist", { rules: [made!] })).code;
    expect(code("com.spotify.client")).toBe("OK_RULE");
    expect(code("com.spotify.client2")).toBe("ASK_TIER");
  });

  test("a yes to some items is none to the rest of their kind (U49)", () => {
    for (const categoryIds of [["large_old_files"], ["user_caches"]]) {
      const params = { categoryIds, itemIds: ["it_00000001"] };
      const { rule: made } = exact("storage_clean", params);
      expect(made!.match).toEqual({ categoryIds: { eq: categoryIds }, itemIds: { eq: ["it_00000001"] } });
      const code = (more: object) => decide({ action: "storage_clean", params: { ...params, ...more } }, nothing, tech, state("assist", { rules: [made!] })).code;
      expect(code({})).toBe("OK_RULE");
      expect(code({ itemIds: ["it_00000002"] })).toBe("ASK_TIER");
      expect(code({ itemIds: ["it_00000001", "it_00000002"] })).toBe("ASK_TIER");
    }
    expect(Object.keys(exact("storage_clean").rule!.match)).toEqual(["categoryIds"]);
  });

  test("not for what needs a yes each time", () => {
    const leftovers = { categoryIds: ["app_leftovers"], itemIds: ["it_0000abcd"] };
    expect(exact("dns_flush").refused?.code).toBe("RULE_ADMIN");
    expect(exact("startup_disable").refused?.code).toBe("RULE_LOCAL_ONLY");
    expect(exact("app_force_quit").refused?.code).toBe("RULE_NOT_AUTO");
    expect(exact("files_trash").refused?.code).toBe("RULE_NOT_AUTO"); // PI-18
    expect(exact("storage_clean", leftovers).refused?.code).toBe("RULE_NOT_AUTO");
    expect(exact("startup_enable").refused?.code).toBe("RULE_NOT_AUTO");
    expect(exact("app_quit", { bundleId: "com.apple.Terminal" }).refused?.code).toBe("RULE_PROTECTED");
  });

  test("PI-39: one from Discord can't be made wider later", () => {
    const { rule: made } = exact("app_quit");
    for (const more of [
      { match: { bundleId: { in: ["com.spotify.client", "com.x"] } } },
      { match: { ...spotify, timeoutS: { eq: 5 } } },
      { until: null },
      { until: NOW + 8 * DAY },
      { effect: "ask" as const },
      { when: { ownerActive: true } },
      { trigger: { appIdle: {} } },
    ]) expect([more, checkRule({ ...made!, ...more }, ctx())?.code]).toEqual([more, "RULE_PLACE"]);
    expect(checkRule(made!, ctx())).toBeNull();
  });
});

describe("which rule counts", () => {
  const caches = { categoryIds: { eq: ["user_caches"] } };
  const code = (action: Action, params: Record<string, unknown>, rules: StoredRule[], found: Partial<Found> = {}, more: Partial<State> = {}) => {
    const { code, ruleId } = decide({ action, params }, { ...nothing, ...found }, tech, state("assist", { rules, ...more }));
    return ruleId ? `${code} ${ruleId}` : code;
  };
  const clean = (rules: StoredRule[], bytes = 5e8, categoryIds = ["user_caches"]) => code("storage_clean", { categoryIds }, rules, { bytes });

  test("the more exact one, then the newer one", () => {
    const wide = rule("auto", "storage_clean", caches, { id: "wide" });
    const small = rule("auto", "storage_clean", { ...caches, bytes: { lte: 1e9 } }, { id: "small" });
    expect(clean([small, wide])).toBe("OK_RULE small");
    expect(clean([small, wide], 5e9)).toBe("OK_RULE wide");
    expect(clean([wide, { ...wide, id: "newer" }])).toBe("OK_RULE newer");
    expect(clean([small, rule("ask", "storage_clean", {}, { id: "ask" })])).toBe("ASK_RULE ask");
    expect(clean([rule("ask", "storage_clean", { bytes: { gte: 1e9 } }, { id: "big" })])).toBe("ASK_TIER");
    expect(clean([{ ...wide, on: false }, { ...small, until: NOW }, { ...wide, proposed: true }])).toBe("ASK_TIER");
  });

  test("“never” isn't got around by batching or spelling; “always” needs all of it", () => {
    const never = rule("deny", "storage_clean", caches, { id: "never" });
    expect(clean([never], 0, ["pkg_brew", "user_caches"])).toBe("RULE_DENY never");
    expect(clean([rule("auto", "storage_clean", caches)], 0, ["pkg_brew", "user_caches"])).toBe("ASK_TIER");
    expect(clean([rule("auto", "storage_clean", { categoryIds: { in: ["user_caches", "pkg_brew"] } }, { id: "any" })])).toBe("OK_RULE any");
    const app = (effect: "auto" | "deny") => code("app_quit", { bundleId: "COM.Spotify.Client" }, [rule(effect, "app_quit", spotify, { id: "r" })]);
    expect(app("deny")).toBe("RULE_DENY r");
    expect(app("auto")).toBe("ASK_TIER");
    const folder = rule("deny", "files_trash", { paths: { prefix: "~/Downloads/" } }, { id: "f" });
    expect(code("files_trash", { paths: ["~/Music/a", "~/DOWNLOADS/b"] }, [folder])).toBe("RULE_DENY f");
    expect(code("files_trash", { paths: ["~/Music/a"] }, [folder], { targets: [{ kind: "path", path: `${HOME}/Downloads/a` }] })).toBe("RULE_DENY f");
    expect(code("files_trash", { paths: ["~/Music/a"] }, [folder])).toBe("ASK_TIER");
    const file = rule("deny", "files_trash", { paths: { eq: "~/Music" } }, { id: "p" });
    expect(code("files_trash", { paths: ["~/music/a"] }, [file])).toBe("RULE_DENY p");
    expect(code("files_trash", { paths: ["~/Musical/a"] }, [file])).toBe("ASK_TIER");
  });

  test("one that says “allow” where no rule can, asks", () => {
    expect(code("app_force_quit", { bundleId: "a.b" }, [rule("auto", "app_force_quit", {}, { id: "r" })])).toBe("ASK_RULE r");
    const label = { label: "com.x.agent" }, enable = rule("auto", "startup_enable", { label: { eq: "com.x.agent" } }, { id: "r" });
    expect(code("startup_enable", label, [enable], { byBasement: true })).toBe("OK_RULE r");
    expect(code("startup_enable", label, [enable])).toBe("ASK_TIER");
  });

  test("one with a trigger is only about what it started itself", () => {
    const idle = rule("auto", "app_quit", spotify, { id: "idle", trigger: { appIdle: {} } });
    const params = { bundleId: "com.spotify.client" };
    expect(code("app_quit", params, [idle])).toBe("ASK_TIER");
    expect(decide({ action: "app_quit", params }, nothing, { who: "rule", ruleId: "idle" }, state("assist", { rules: [idle] })).code).toBe("OK_RULE");
  });

  test("conditions: what isn't known allows nothing, but still forbids", () => {
    const params = { bundleId: "com.spotify.client" }, when = { ownerActive: false };
    const at = (effect: "auto" | "deny", ownerActive: boolean | null) => code("app_quit", params, [rule(effect, "app_quit", spotify, { id: "r", when })], {}, machine({ ownerActive }));
    expect([at("auto", false), at("auto", true), at("auto", null)]).toEqual(["OK_RULE r", "ASK_TIER", "ASK_TIER"]);
    expect([at("deny", false), at("deny", true), at("deny", null)]).toEqual(["RULE_DENY r", "ASK_TIER", "RULE_DENY r"]);
  });
});

test("the website sees what a rule really matches", () => {
  const made = make({ ...good, when: { idleHours: 8 } }, "tech").rule!;
  expect(ruleView(made)).toEqual({
    id: "new", action: "app_quit", text: "Quit com.spotify.client whenever it is asked, when it hasn't been used for 8 hours",
    scope: "app quit: bundleId com.spotify.client; when it hasn't been used for 8 hours; at most 10 a day",
    until: null, on: false, proposed: true, madeVia: "tech",
  });
});
