// The owner's rules: what runs without asking, what always asks, what never runs. The tech can
// propose one, but only the owner turns it on. Everything about a rule is checked when it's
// made, when it's accepted, and again when it's loaded, because by then its app may be protected.
import { z } from "zod";
import type { Action, Rule, Via } from "../../../shared/basement.ts";
import { allTargets, entryOf, isAction, needsAdmin, needsItems, paramNames, sentence } from "./catalog.ts";
import { condition, holdsNow, isReadable } from "./conditions.ts";
import { forbiddenPath, isOwnId } from "./forbidden.ts";
import { DISCORD_RULE_TTL, RULE_PER_DAY, RULE_TTL } from "./limits.ts";
import { expandHome, fold, isInAnySpelling, pathProblem } from "./paths.ts";
import { clean, hasUnseen, say, type Reason } from "./reasons.ts";
import type { Asker, Constraint, Env, Found, GuardedSet, Prepared, Refused, State, StoredRule, Target } from "./types.ts";
import { ruleScope, ruleText } from "./words.ts";

// ---- Which rule is about this action -------------------------------------------------------------

const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : [value]);
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/**
 * One constraint against one parameter. A rule that allows something needs every value of a list
 * to fit. A rule that asks or forbids needs only one: otherwise "never clean A" would be got
 * around by cleaning A and B together, or by writing A in capitals.
 */
function fits(constraint: Constraint, value: unknown, effect: StoredRule["effect"], isPath: boolean, home: string): boolean {
  if ("lte" in constraint) return typeof value === "number" && value <= constraint.lte;
  if ("gte" in constraint) return typeof value === "number" && value >= constraint.gte;
  if (value === undefined) return false;
  const full = (one: unknown) => (isPath && typeof one === "string" ? expandHome(one, home) : one);
  const strict = effect === "auto";
  const one = (value: unknown, wanted: unknown) => {
    if (strict || typeof value !== "string" || typeof wanted !== "string") return same(value, wanted);
    return isPath ? isInAnySpelling(value, wanted) : fold(value) === fold(wanted);
  };
  const values = list(value);
  if ("prefix" in constraint) {
    const prefix = String(full(constraint.prefix));
    const starts = (text: unknown) => typeof text === "string" && (strict ? text.startsWith(prefix) : fold(text).startsWith(fold(prefix)));
    return strict ? values.every(starts) : values.some(starts);
  }
  const wanted = ("eq" in constraint ? list(constraint.eq) : constraint.in).map(full);
  if (!strict) return values.some((value) => wanted.some((want) => one(value, want)));
  const all = values.length > 0 && values.every((value) => wanted.some((want) => one(value, want)));
  return "eq" in constraint ? all && values.length === wanted.length : all;
}

function applies(rule: StoredRule, prepared: Prepared, found: Found, asker: Asker, state: State): boolean {
  if (rule.action !== prepared.action || !rule.on || rule.proposed || (rule.until !== null && state.now >= rule.until)) return false;
  // One with a trigger is only about what it started itself.
  if (rule.trigger && !(asker.who === "rule" && asker.ruleId === rule.id)) return false;
  const { env, machine, now } = state;
  const targets = allTargets(prepared, found, env);
  const params = prepared.params as Record<string, unknown>;
  for (const [name, constraint] of Object.entries(rule.match)) {
    const value = name === "bytes" ? found.bytes : params[name];
    // Also where the paths really lead.
    const paths = name === "paths" ? targets.flatMap(({ path }) => (path ? [path] : [])) : null;
    if (!fits(constraint, paths ? [...new Set(paths)] : value, rule.effect, !!paths, env.home)) return false;
  }
  if (!rule.when) return true;
  const holds = holdsNow(rule.when, targets.find(({ bundleId }) => bundleId)?.bundleId, machine, now);
  // Not known: then it doesn't allow anything, but it does ask or forbid.
  return rule.effect === "auto" ? holds === true : holds !== false;
}

/** The rule that counts: forbidding before asking before allowing, then the more exact one, then the newer one (later in the list). */
export function matchRules(prepared: Prepared, found: Found, asker: Asker, state: State): { rule: StoredRule | null; effect: StoredRule["effect"] } {
  const scope = entryOf(prepared.action).rules(prepared.params, found);
  const matching = state.rules
    .filter((rule) => (rule.effect === "deny" || scope !== "none") && applies(rule, prepared, found, asker, state))
    // Where a rule can't allow, one that says so still asks.
    .map((rule) => ({ rule, effect: rule.effect === "auto" && scope !== "auto" ? ("ask" as const) : rule.effect }));
  for (const effect of ["deny", "ask", "auto"] as const) {
    const [best] = matching.filter((one) => one.effect === effect).reverse().sort((a, b) => Object.keys(b.rule.match).length - Object.keys(a.rule.match).length);
    if (best) return best;
  }
  return { rule: null, effect: "ask" };
}

// ---- Making one ----------------------------------------------------------------------------------

export interface RuleContext {
  now: number;
  env: Env;
  guarded: GuardedSet;
  /** The rules there are, to find the same one. */
  rules: StoredRule[];
}
type Made = { rule: StoredRule; refused: null } | { rule: null; refused: Refused };

const refuse = (code: Reason, values?: Record<string, string>): Refused => ({ code, why: say(code, values) });
const no = (code: Reason, values?: Record<string, string>): Made => ({ rule: null, refused: refuse(code, values) });

const value = z.union([z.string().max(1024), z.number(), z.boolean(), z.array(z.string().max(1024)).min(1).max(50)]);
const constraint: z.ZodType<Constraint> = z.union(
  [
    z.strictObject({ eq: value }),
    z.strictObject({ in: z.array(z.union([z.string().max(1024), z.number(), z.boolean()])).min(1).max(20) }),
    z.strictObject({ prefix: z.string().min(1).max(1024) }),
    z.strictObject({ lte: z.number() }),
    z.strictObject({ gte: z.number() }),
  ],
  "it takes exactly one of eq, in, prefix, lte and gte.",
);
const schedule = /^(daily|weekly (mon|tue|wed|thu|fri|sat|sun)|monthly ([1-9]|1\d|2[0-8])) ([01]\d|2[0-3]):[0-5]\d$/;
const trigger = z.union([
  z.strictObject({ schedule: z.string().regex(schedule) }),
  z.strictObject({ appIdle: z.strictObject({}) }),
  z.strictObject({ incident: z.strictObject({ kind: z.string().regex(/^[a-z][a-z0-9_]{0,39}$/) }) }),
]);
/** What can be said about a new rule. Its id, who made it and whether it's on are never taken from outside. */
const draft = z.strictObject({
  effect: z.enum(["auto", "ask", "deny"]),
  action: z.string(),
  match: z.record(z.string(), constraint).default({}),
  when: condition.nullable().default(null),
  trigger: z.unknown().optional(),
  maxPerDay: z.int().min(1).max(1000).default(RULE_PER_DAY),
  /** Milliseconds since 1970, or null for ever. */
  until: z.number().nullable().optional(),
});
export type RuleDraft = z.input<typeof draft>;

/**
 * Makes a rule from what somebody wrote. The tech's is only proposed: off until the owner accepts
 * it. The owner can write one in the basement; on Discord there is only "Always allow" (`exactRule`).
 */
export function makeRule(input: unknown, id: string, by: "basement" | "tech", ctx: RuleContext): Made {
  if (Buffer.byteLength(JSON.stringify(input) ?? "") > 8192) return no("RULE_INVALID", { detail: "there is too much in it." });
  const parsed = draft.safeParse(input);
  if (!parsed.success) return no("RULE_INVALID", { detail: sentence(parsed.error) });
  const { action, until, trigger: starts, ...rest } = parsed.data;
  if (action === "*") return no("RULE_WILDCARD");
  if (!isAction(action)) return no("E_UNKNOWN_ACTION", { name: action });
  const start = trigger.nullable().safeParse(starts ?? null);
  if (!start.success) return no("RULE_TRIGGER");
  const owner = by === "basement";
  const rule: StoredRule = {
    ...rest, id, action, trigger: start.data, on: owner, proposed: !owner, madeVia: by, about: null,
    // The tech can ask for an end, not for a rule for ever.
    until: until === undefined ? (owner ? ctx.now + RULE_TTL : null) : until,
  };
  const refused = checkRule(rule, ctx);
  return refused ? { rule: null, refused } : { rule, refused: null };
}

/**
 * "Always allow": a rule for exactly this action again. From Discord it always ends after 7 days,
 * from the basement after 30. `about` is what the owner saw, such as the app's name.
 */
export function exactRule(prepared: Prepared, found: Found, id: string, via: "basement" | "discord", ctx: RuleContext, about: string | null = null): Made {
  const { action } = prepared;
  const entry = entryOf(action);
  if (needsAdmin(action)) return no("RULE_ADMIN");
  if (entry.localOnly?.(found) || ctx.env.localOnlyExtra?.includes(action)) return no("RULE_LOCAL_ONLY");
  if (entry.rules(prepared.params, found) !== "auto") return no("RULE_NOT_AUTO");
  const params = prepared.params as Record<string, unknown>;
  // A yes to some items is no yes to everything of their kind.
  const pins = new Set([...pinsOf(action, params.categoryIds, ctx.env), ...(params.itemIds ? ["itemIds"] : [])]);
  const rule: StoredRule = {
    id, effect: "auto", action, match: Object.fromEntries([...pins].map((name) => [name, { eq: params[name] }])),
    when: null, trigger: null, maxPerDay: RULE_PER_DAY, until: ctx.now + (via === "discord" ? DISCORD_RULE_TTL : RULE_TTL),
    on: true, proposed: false, madeVia: via, about: about && clean(about),
  };
  const refused = checkRule(rule, ctx);
  return refused ? { rule: null, refused } : { rule, refused: null };
}

/** The owner's yes to a rule that the tech proposed. Only in the basement. */
export function acceptRule(rule: StoredRule, by: Via, ctx: RuleContext): Made {
  if (by !== "basement") return no("RULE_OWNER");
  const accepted = { ...rule, on: true, proposed: false, until: rule.until ?? ctx.now + RULE_TTL };
  const refused = checkRule(accepted, ctx);
  return refused ? { rule: null, refused } : { rule: accepted, refused: null };
}

/** Turns a rule on or off. Off always works for the owner; on is checked like a new one. */
export function switchRule(rule: StoredRule, on: boolean, by: Via, ctx: RuleContext): Made {
  if (by !== "basement" || (on && rule.proposed)) return no("RULE_OWNER");
  const refused = on ? checkRule(rule, ctx) : null;
  return refused ? { rule: null, refused } : { rule: { ...rule, on }, refused: null };
}

/** The parameters a rule that allows it must name. Things chosen one by one are named one by one here, too. */
function pinsOf(action: Action, categoryIds: unknown, env: Env): readonly string[] {
  const { pins } = entryOf(action);
  return action === "storage_clean" && needsItems(env, list(categoryIds).map(String)) ? [...pins, "itemIds"] : pins;
}

const wantedOf = (constraint: Constraint | undefined): unknown[] =>
  !constraint ? [] : "eq" in constraint ? list(constraint.eq) : "in" in constraint ? constraint.in : "prefix" in constraint ? [constraint.prefix] : [];

/** Why this rule can't be, or null. Also for the stored ones, each time they are loaded: turn off what doesn't pass, and tell the owner. */
export function checkRule(rule: StoredRule, ctx: RuleContext): Refused | null {
  const { action, effect, match, when } = rule;
  const { env, guarded, now } = ctx;
  const entry = entryOf(action);
  const invalid = (detail: string) => refuse("RULE_INVALID", { detail });

  // How it's written.
  const names = paramNames(action);
  for (const [name, constraint] of Object.entries(match)) {
    const sized = "lte" in constraint || "gte" in constraint;
    if (name !== "bytes" && !names.includes(name)) return invalid(`${action} has no parameter called “${name}”.`);
    if (sized !== (name === "bytes")) return invalid("lte and gte are for bytes, and bytes takes only those.");
    if (wantedOf(constraint).some((one) => typeof one === "string" && (!one || hasUnseen(one)))) return invalid(`${name} is empty or has an invisible character in it.`);
    if (name !== "paths") continue;
    for (const path of wantedOf(constraint).map(String)) {
      const isFolder = "prefix" in constraint;
      if (isFolder && !path.endsWith("/")) return invalid("a folder of paths ends in a slash.");
      const problem = pathProblem(isFolder ? path.slice(0, -1) : path);
      if (problem) return invalid(problem);
    }
  }
  if (when && !isReadable(when)) return refuse("RULE_CONDITION");
  if (rule.trigger && (effect === "deny" || ("appIdle" in rule.trigger && action !== "app_quit"))) return refuse("RULE_TRIGGER");

  // Forbidding makes things only stricter, so it may be about anything. The others not.
  if (effect !== "deny") {
    if (needsAdmin(action)) return refuse("RULE_ADMIN");
    const texts = (name: string) => wantedOf(match[name]).map(String);
    const paths = texts("paths").map((path) => expandHome(path, env.home).replace(/\/$/, ""));
    if ([...texts("bundleId"), ...texts("label")].some((id) => isOwnId(id, env))) return refuse("RULE_SELF");
    for (const path of paths) {
      const code = forbiddenPath(path, "home", env, guarded);
      if (code) return refuse(code === "T3_SELF" ? "RULE_SELF" : "RULE_FORBIDDEN");
    }
    const targets: Target[] = [
      ...texts("bundleId").map((bundleId) => ({ kind: "app" as const, bundleId })),
      ...texts("label").map((label) => ({ kind: "startup" as const, label })),
      ...paths.map((path) => ({ kind: "path" as const, path })),
    ];
    const [hit] = action === "app_launch" ? [] : guarded.match(targets);
    if (hit) return refuse("RULE_PROTECTED", { target: hit.name });
    // What nobody found on the Mac yet counts as the best case: whether the basement turned a
    // startup item off is looked at again for each action.
    const scope = entry.rules({ categoryIds: texts("categoryIds") }, { targets: [], bytes: 0, byBasement: true });
    if (scope === "none") return refuse("RULE_NOT_AUTO");
    if (effect === "auto") {
      if (env.localOnlyExtra?.includes(action)) return refuse("RULE_LOCAL_ONLY");
      if (scope !== "auto") return refuse("RULE_NOT_AUTO");
      const missing = pinsOf(action, texts("categoryIds"), env).filter((name) => !match[name] || "prefix" in match[name]);
      if (missing.length) return refuse("RULE_UNPINNED", { params: missing.join(", ") });
    }
  }

  if (rule.until !== null && rule.until <= now) return refuse("RULE_EXPIRED");
  // From Discord only what "Always allow" makes there, even if somebody edits it later.
  if (rule.madeVia === "discord") {
    const pins = pinsOf(action, wantedOf(match.categoryIds), env);
    const exact =
      effect === "auto" && !when && !rule.trigger && pins.every((name) => match[name]) &&
      Object.entries(match).every(([name, constraint]) => "eq" in constraint && (pins.includes(name) || name === "itemIds"));
    if (!exact || rule.until === null || rule.until > now + DISCORD_RULE_TTL) return refuse("RULE_PLACE");
  }
  const key = ruleKey(rule);
  if (ctx.rules.some((other) => other.id !== rule.id && (other.until === null || other.until > now) && ruleKey(other) === key)) return refuse("RULE_DUPLICATE");
  return null;
}

/** The same for two rules that say the same. */
const ruleKey = ({ effect, action, match, when, trigger }: StoredRule) =>
  JSON.stringify([effect, action, Object.entries(match).sort(([a], [b]) => (a < b ? -1 : 1)), when, trigger]);

/** The rule as the website shows it. Its words come from what it really matches, never from who proposed it. */
export const ruleView = (rule: StoredRule): Rule => ({
  id: rule.id, text: ruleText(rule), action: rule.action, scope: ruleScope(rule), until: rule.until, on: rule.on, proposed: rule.proposed, madeVia: rule.madeVia,
});

