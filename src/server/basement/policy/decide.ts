// The decision: may this run now, does it wait for the owner, or never run? The steps go in a
// fixed order, and a later step can only be stricter than an earlier one. So no rule, mode or
// place loosens what is forbidden or protected.
import type { ActionRequest, ModeRequest } from "../../../shared/basement.ts";
import { allTargets, categoryOf, entryOf, needsAdmin, prepare, removes } from "./catalog.ts";
import { forbidden } from "./forbidden.ts";
import { MAX_DAY_AUTO, MAX_DAY_BYTES, MAX_ITEMS, MAX_RUN_ACTIONS, MAX_RUN_PENDING, OVERRIDE_TTL } from "./limits.ts";
import { say, type Reason } from "./reasons.ts";
import { matchRules } from "./rules.ts";
import type { Admin, Asker, Decision, Found, Override, Refused, State, StoredRule } from "./types.ts";
import { ruleText } from "./words.ts";

/** Decides about one action. For several at once, use `decideAll`. */
export function decide(request: ActionRequest, found: Found, asker: Asker, state: State): Decision {
  return judge(request, found, asker, state, false);
}

/**
 * Checks once more, right before the action runs, with what is true by then. What the owner
 * approved isn't asked about again: only whether it is still possible, not forbidden and not
 * protected. What a rule or autopilot allowed is decided anew (`automatic`), and may only run
 * if that says `allow` again. Compare the hash with the approved one, too.
 */
export function recheck(request: ActionRequest, found: Found, asker: Asker, state: State, automatic: boolean): Decision {
  const decision = judge(request, found, asker, state, !automatic);
  if (decision.outcome !== "refuse" || !decision.code.startsWith("PROTECTED") || decision.code === "PROTECTED_BUILD") return decision;
  return { ...decision, code: "STALE_PROTECTED", why: say("STALE_PROTECTED"), overridable: false };
}

const clock = (at: number) => new Date(at).toTimeString().slice(0, 5);

function adminRefusal(admin: Admin): { code: Reason; values?: Record<string, string> } | null {
  if (admin.can) return null;
  if (admin.why === "locked") return { code: "SUDO_LOCKED", values: { time: clock(admin.until) } };
  return { code: ({ unreadable: "SUDO_UNREADABLE", no_password: "SUDO_NO_PASSWORD", not_admin: "SUDO_NOT_ADMIN" } as const)[admin.why] };
}

function judge(request: ActionRequest, found: Found, asker: Asker, state: State, approved: boolean): Decision {
  const { env, guarded, counts } = state;

  // 1. Something the basement can do, with parameters that make sense.
  const base: Decision = {
    outcome: "refuse", code: "E_INVALID_PARAMS", why: "", tier: "T3", localOnly: false, admin: false,
    overridable: false, overridden: false, canAlways: false, notice: false, ruleId: null, guarded: [], prepared: null,
  };
  const prepared = prepare(request, env);
  if ("code" in prepared) return { ...base, ...prepared };
  const { action, params } = prepared;
  const entry = entryOf(action);
  const admin = needsAdmin(action, found);
  base.prepared = prepared;
  base.admin = admin;
  const tooMuch = removes(action) && counts.dayBytes + found.bytes > MAX_DAY_BYTES;
  base.localOnly = admin || tooMuch || !!entry.localOnly?.(found) || !!env.localOnlyExtra?.includes(action);
  const end = (outcome: Decision["outcome"], code: Reason, values?: Record<string, string | number>, more?: Partial<Decision>): Decision => ({
    ...base, outcome, code, why: say(code, values), ...more,
  });
  const wrong = entry.problemFound?.(params, found, env);
  if (wrong) return end("refuse", "E_INVALID_PARAMS", { detail: wrong });
  if (entry.ownerOnly && asker.who !== "owner") return end("refuse", "OWNER_ONLY");

  // 2. The red button.
  const tier = entry.tier(params, found, env);
  if (state.paused) return end("refuse", "PAUSED", {}, { tier });

  // 3. Forbidden.
  const never = forbidden(prepared, found, env, guarded);
  if (never) return end("refuse", never, {}, { notice: true });
  base.tier = tier;

  // 4. Protected. Opening an app takes nothing away from it, so that is always fine.
  const hits = action === "app_launch" ? [] : guarded.match(allTargets(prepared, found, env));
  if (hits.length) {
    base.guarded = hits;
    const overridden = !admin && asker.who === "owner" && asker.via === "basement" && state.overrides.some((one) => one.hash === prepared.hash && !one.used && state.now < one.until);
    if (!overridden) {
      const { name, reason } = hits[0]!;
      return end("refuse", admin ? "PROTECTED" : "PROTECTED_OVERRIDABLE", { target: name, reason }, { overridable: !admin });
    }
    base.overridden = true;
    base.localOnly = true;
  }
  if (action === "storage_clean" && state.machine.protectedBuild) {
    const gated = prepared.params.categoryIds.flatMap((id) => categoryOf(env, id)?.gated ? [categoryOf(env, id)!.name] : []);
    if (gated.length) return end("refuse", "PROTECTED_BUILD", { cache: gated.join(", ") });
  }

  // 5. The admin password: never without it, so never by a rule or autopilot.
  if (admin) {
    const cannot = adminRefusal(state.admin);
    if (cannot) return end("refuse", cannot.code, cannot.values);
    if (asker.who === "rule") return end("refuse", "RULE_ADMIN");
    if (approved) return end("allow", "OK_RECHECK");
    if (counts.adminRunning) return end("refuse", "SUDO_BUSY");
    return limited(end("ask", "ASK_ADMIN"));
  }
  if (approved) return end("allow", "OK_RECHECK");

  // 6. The owner's own click in the room is the yes. No limit counts it, but its bytes do count for others.
  if (asker.who === "owner" && asker.via === "basement" && (tier === "T1" || asker.confirmed)) {
    if (base.localOnly && state.localOnlyLoopback && !asker.loopback) return end("ask", "ASK_LOOPBACK");
    return end("allow", "OK_OWNER");
  }

  // 7. The rules: never beats ask, ask beats allow.
  if (asker.who === "rule" && state.mode === "observe") return end("refuse", "OBSERVE_NO_RULES");
  base.canAlways = !base.localOnly && entry.rules(params, found) === "auto";
  const { rule, effect } = matchRules(prepared, found, asker, state);
  if (rule) {
    base.ruleId = rule.id;
    const values = { rule: ruleText(rule) };
    if (effect === "deny") return end("refuse", "RULE_DENY", values, { canAlways: false });
    if (effect === "ask") return limited(end("ask", "ASK_RULE", values));
    if (state.mode !== "observe" && !base.localOnly) return limited(end("allow", "OK_RULE", values, { notice: true }), rule);
  }

  // 8. What the mode says.
  if (tier === "T1" && state.mode === "autopilot" && !base.localOnly) return limited(end("allow", "OK_AUTOPILOT", {}, { notice: true }));
  return limited(end("ask", state.mode === "observe" ? "ASK_OBSERVE" : base.localOnly ? "ASK_LOCAL_ONLY" : "ASK_TIER"));

  // 9. The limits only make it stricter: from allowed to asked, from asked to refused.
  function limited(decision: Decision, by?: StoredRule): Decision {
    let now = decision;
    const ask = (code: Reason, values?: Record<string, string | number>) => (now = end("ask", code, values));
    if (now.outcome === "allow") {
      if (counts.dayAuto >= MAX_DAY_AUTO) ask("ASK_DAY_AUTO", { n: MAX_DAY_AUTO });
      else if (by && (counts.ruleDay[by.id] ?? 0) >= by.maxPerDay) ask("ASK_RULE_DAY", { rule: ruleText(by), n: counts.ruleDay[by.id]! });
    }
    if (asker.who === "owner" && asker.via === "basement") return now;
    if (tooMuch && !admin) ask("ASK_BYTES");
    if (asker.who !== "tech") return now;
    if (counts.runActions >= MAX_RUN_ACTIONS) return end("refuse", "RUN_ACTIONS", { n: MAX_RUN_ACTIONS });
    if (now.outcome === "ask" && counts.runPending >= MAX_RUN_PENDING) return end("refuse", "RUN_PENDING", { n: MAX_RUN_PENDING });
    return now;
  }
}

/**
 * Decides about all the items of one request. What an earlier item removes or uses up counts for
 * the later ones, so splitting something up gets nobody past a limit. `refused` is about the
 * request as a whole; otherwise there is one decision per item, in the same order.
 */
export function decideAll(items: { request: ActionRequest; found: Found }[], asker: Asker, state: State): { refused: Refused } | { refused: null; decisions: Decision[] } {
  const whole = (code: Reason, values?: Record<string, number>) => ({ refused: { code, why: say(code, values) } });
  if (!items.length) return whole("E_EMPTY");
  if (items.length > MAX_ITEMS) return whole("E_TOO_MANY", { n: MAX_ITEMS });
  const prepared = items.map(({ request }) => prepare(request, state.env));
  const kinds = new Set(prepared.flatMap((one, i) => ("code" in one ? [] : [needsAdmin(one.action, items[i]!.found)])));
  // The password is typed once for a whole work order, so nothing else may hide in it.
  if (kinds.size > 1) return whole("E_MIXED");

  const counts = { ...state.counts, ruleDay: { ...state.counts.ruleDay } };
  const seen = new Set<string>();
  const decisions = items.map(({ request, found }, i) => {
    const one = prepared[i]!;
    const decision = decide(request, found, asker, { ...state, counts });
    if (!("code" in one)) {
      if (seen.has(one.hash)) return { ...decision, outcome: "refuse" as const, code: "E_DUPLICATE" as const, why: say("E_DUPLICATE"), overridable: false };
      seen.add(one.hash);
    }
    if (decision.outcome === "refuse") return decision;
    if (decision.prepared && removes(decision.prepared.action)) counts.dayBytes += found.bytes;
    if (decision.outcome === "allow") {
      counts.runActions++;
      if (isAutomatic(decision)) counts.dayAuto++;
      if (decision.ruleId) counts.ruleDay[decision.ruleId] = (counts.ruleDay[decision.ruleId] ?? 0) + 1;
    }
    return decision;
  });
  // Protection is overridden for one action at a time: alone on its own work order.
  if (seen.size > 1) {
    for (const decision of decisions) {
      if (!decision.overridable) continue;
      decision.overridable = false;
      decision.code = "PROTECTED";
      decision.why = say("PROTECTED", { target: decision.guarded[0]!.name, reason: decision.guarded[0]!.reason });
    }
  }
  return { refused: null, decisions };
}

/** It runs without anyone's yes: by a rule or autopilot. */
export const isAutomatic = ({ code }: { code: Reason }) => code === "OK_RULE" || code === "OK_AUTOPILOT";

/** The owner's yes to doing one protected thing anyway. For exactly this action, once, and soon. */
export const grantOverride = (hash: string, now: number): Override => ({ hash, until: now + OVERRIDE_TTL, used: false });

/** The same question for the tools that only look. */
export function decideRead(tier: "T0" | "T1-read", asker: Asker, { paused }: Pick<State, "paused">): Refused & { outcome: Decision["outcome"] } {
  const end = (outcome: Decision["outcome"], code: Reason) => ({ outcome, code, why: say(code) });
  if (paused && !(tier === "T0" && asker.who === "owner")) return end("refuse", "PAUSED");
  if (tier === "T0") return end("allow", "OK_READ");
  return asker.who === "owner" || (asker.who === "tech" && asker.ownerStarted) ? end("allow", "OK_T1_READ") : end("ask", "ASK_T1_READ");
}

/** May this change of the mode, or of the red button, be made from here? Null if so. */
export function checkMode(change: ModeRequest, by: "basement" | "discord" | "tech" | "rule" | "autopilot"): Refused | null {
  const refuse = (code: Reason) => ({ code, why: say(code) });
  if (by !== "basement" && by !== "discord") return refuse("MODE_OWNER");
  return change.mode === "autopilot" && by !== "basement" ? refuse("MODE_PLACE") : null;
}
