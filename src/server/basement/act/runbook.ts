// The owner's rules, as they're kept. What a rule may say is the policy's matter.
import type { Rule } from "../../../shared/basement.ts";
import { Refusal } from "../../errors.ts";
import { acceptRule, checkRule, exactRule, makeRule, ruleView, switchRule, type Env, type GuardedSet, type RuleContext, type StoredRule } from "../policy/index.ts";
import { newId, type Records } from "./records.ts";
import type { Job, Tables } from "./tables.ts";

/** Proposals that wait for the owner. More would only be a way to be asked less. */
const MAX_PROPOSED = 20;

export class Runbook {
  constructor(private options: { tables: Tables; records: Records; env: Env; guarded: () => GuardedSet; now: () => number }) {}

  /** The oldest first. */
  all = (): StoredRule[] => this.options.tables.list("rule");
  view = (): Rule[] => this.all().map(ruleView);

  private context = (rules = this.all()): RuleContext => ({ now: this.options.now(), env: this.options.env, guarded: this.options.guarded(), rules });

  private save(rule: StoredRule): Rule {
    const { tables, records } = this.options;
    const view = ruleView(rule);
    tables.store.tx(() => {
      tables.set("rule", rule);
      records.emit({ type: "basement.rule", rule: view });
    });
    return view;
  }

  private rule(id: string): StoredRule {
    const rule = this.options.tables.get("rule", id);
    if (!rule) throw new Refusal("That rule isn't there any more.", 404);
    return rule;
  }

  /** Every rule is looked at again when compAIny starts: what it's about may be protected by now. */
  check() {
    const kept: StoredRule[] = [];
    for (const rule of this.all()) {
      const refused = rule.on ? checkRule(rule, this.context(kept)) : null;
      if (refused) this.off(rule, refused.why);
      kept.push(rule);
    }
  }

  /** Turns off those whose time is over. */
  expire() {
    for (const rule of this.all()) if (rule.on && rule.until !== null && rule.until <= this.options.now()) this.off(rule, "Its time is over.", "info");
  }

  private off(rule: StoredRule, why: string, level: "info" | "warn" = "warn") {
    this.options.tables.store.tx(() => {
      const { text } = this.save({ ...rule, on: false });
      this.options.records.notice(level, `A rule was turned off: ${text}. ${why}`);
    });
  }

  /** The tech's own idea. It does nothing until the owner accepts it. */
  propose(draft: unknown): Rule {
    if (this.all().filter(({ proposed }) => proposed).length >= MAX_PROPOSED) throw new Refusal(`${MAX_PROPOSED} proposed rules already wait for the owner.`);
    const { rule, refused } = makeRule(draft, newId("rule"), "tech", this.context());
    if (refused) throw new Refusal(refused.why, 400);
    return this.options.tables.store.tx(() => {
      const view = this.save(rule);
      this.options.records.happened({ who: "tech", via: "tech", kind: "tool", text: `Proposed a rule: ${view.text}`, result: "It waits for you in the runbook." });
      return view;
    });
  }

  /** "Always allow". The same rule may be there already, but off or about to end: then this one takes its place. */
  always(job: Job, via: "basement" | "discord") {
    const { prepared, found } = job;
    const rules = this.all();
    const about = found.targets.find(({ name }) => name)?.name ?? null;
    const made = exactRule(prepared, found, newId("rule"), via, this.context(rules), about);
    if (made.rule) return this.made(made.rule, via);
    if (made.refused.code !== "RULE_DUPLICATE") throw new Refusal(made.refused.why);
  }

  private made(rule: StoredRule, via: "basement" | "discord") {
    const { text } = this.save(rule);
    this.options.records.byOwner(via, `Made a rule: ${text}`);
    // Seen in the room, too, by whoever didn't make it.
    if (via === "discord") this.options.records.notice("info", `A new rule from Discord, for 7 days: ${text}`);
  }

  /** The owner accepts a proposed rule, or turns one on or off. Only in the room. */
  change(id: string, { on, accept }: { on?: boolean; accept?: true }): Rule {
    const { tables, records } = this.options;
    let rule = this.rule(id);
    for (const { made, words } of [
      ...(accept ? [{ made: (one: StoredRule) => acceptRule(one, "basement", this.context()), words: "Accepted a rule" }] : []),
      ...(on !== undefined ? [{ made: (one: StoredRule) => switchRule(one, on, "basement", this.context()), words: on ? "Turned a rule on" : "Turned a rule off" }] : []),
    ]) {
      const next = made(rule);
      if (next.refused) throw new Refusal(next.refused.why);
      rule = next.rule;
      tables.store.tx(() => records.byOwner("basement", `${words}: ${this.save(rule).text}`));
    }
    return ruleView(rule);
  }

  remove(id: string) {
    const { tables, records } = this.options;
    const { text } = ruleView(this.rule(id));
    tables.store.tx(() => {
      tables.remove("rule", id);
      records.emit({ type: "basement.ruleRemoved", ruleId: id });
      records.byOwner("basement", `Took a rule out: ${text}`);
    });
  }
}
