// The basement's policy: what may run, what waits for the owner, what never runs. Pure: it
// decides and does nothing. In order of use:
//
// 1. `prepare` checks an action's parameters and writes them out in full.
// 2. Look it up on the Mac (`Found`) and gather the `State`.
// 3. `decideAll` (or `decide` for one): run it, make a work order of it, or refuse it.
//    `describe` and `describeOrder` have the words for it.
// 4. `checkAnswer` when the owner answers. With "always", `exactRule` makes the rule.
// 5. `recheck` right before it runs, with a fresh `Found` and `State`. Its hash must be the approved one,
//    and if it says `localOnly` or a higher tier than the order did, the yes was for something else.
// 6. `undoRequest` for the logbook.
export { ACTIONS, isAction, needsAdmin, prepare, removes, schemaOf } from "./catalog.ts";
export { checkMode, decide, decideAll, decideRead, grantOverride, isAutomatic, recheck } from "./decide.ts";
export { checkAnswer, type Answer, type AnswerCheck, type ItemToAnswer, type OrderToAnswer } from "./answer.ts";
export { acceptRule, checkRule, exactRule, makeRule, ruleView, switchRule, type RuleContext, type RuleDraft } from "./rules.ts";
export { describe, describeOrder, undoRequest, undoWindow, type ActionWords } from "./words.ts";
export { SENSITIVE } from "./forbidden.ts";
export { clean, RESERVED_TAGS, say, tame, type Reason } from "./reasons.ts";
export { DISCORD_RULE_TTL, MAX_DAY_BYTES, MAX_ITEMS, ORDER_TTL, OVERRIDE_TTL, RULE_TTL, START_GRACE } from "./limits.ts";
export type * from "./types.ts";
