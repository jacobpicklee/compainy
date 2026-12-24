// How far one turn of the tech may go. Together with the policy's own limits (actions and work
// orders per turn) these only catch turns that have gone wrong.
const MINUTE = 60_000;

/** The owner is waiting for an answer. */
export const TECH_LIMITS = { access: "none", maxTurns: 40, maxUsd: 3 } as const;
export const TURN_MS = 10 * MINUTE;
export const MAX_CALLS = 150;
/** The same refused thing this often, and it isn't even asked any more. */
export const MAX_SAME_REFUSED = 2;
export const MAX_NOTICES = 3;
export const MAX_NOTES = 10;
/** Rules of the tech that may wait for the owner at once. */
export const MAX_RULES = 5;

export const MAX_MESSAGE = 10_000;
export const MAX_REPLY = 20_000;
/** What was said is shown this far back, like on the website. */
export const KEEP_SAID = 200;
/** How much of it a new session is told. */
export const RECAP = 12;
/** News that waits for his next turn. The oldest go first. */
export const KEEP_NEWS = 20;

/** Characters in one tool result. What doesn't fit comes with the next page. */
export const PAGE = 8_000;
export const LONG_PAGE = 16_000;
/** One text from the Mac. */
export const MAX_TEXT = 512;
