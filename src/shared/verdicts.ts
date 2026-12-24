// What is settled and what is still open, of everything that the checkers found.
import type { Finding, Verdict } from "./types.ts";

/**
 * The newest look by the same checker that takes the place of this one: what it doesn't bring up is
 * settled. A look at a merge doesn't replace one at the whole card. None: this is their last word.
 */
export const lookedAgain = (verdict: Verdict, all: Verdict[]) =>
  all.findLast((later) => later.role === verdict.role && later.round > verdict.round && (!later.onlyMerge || verdict.onlyMerge));

/** The last word of everybody who checked. */
export const lastWords = (all: Verdict[]) => all.filter((verdict) => !lookedAgain(verdict, all));

/** What nobody has said is settled. */
export const openFindings = (all: Verdict[]): Finding[] => lastWords(all).flatMap(({ findings }) => findings);
