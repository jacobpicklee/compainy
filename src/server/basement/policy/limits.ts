// The policy's numbers. They are code: no setting raises them.
const MINUTE = 60_000, HOUR = 60 * MINUTE;
export const DAY = 24 * HOUR;

/** Items in one work order. */
export const MAX_ITEMS = 25;
/** Actions that one turn of the tech may run. */
export const MAX_RUN_ACTIONS = 20;
/** Work orders of one turn that may wait at once. */
export const MAX_RUN_PENDING = 5;
/** Actions by rules and autopilot in 24 hours, before the owner is asked again. */
export const MAX_DAY_AUTO = 50;
/** Removing more than this in 24 hours can only be approved in the basement. */
export const MAX_DAY_BYTES = 20e9;
/** How often one rule may act in 24 hours, unless it says otherwise. */
export const RULE_PER_DAY = 10;

/** How long a work order waits for an answer. */
export const ORDER_TTL = 30 * MINUTE;
/** An approved order that couldn't start this long after it expired isn't run any more. */
export const START_GRACE = 10 * MINUTE;
export const OVERRIDE_TTL = 10 * MINUTE;
/** A rule made in the basement, unless the owner says otherwise. */
export const RULE_TTL = 30 * DAY;
/** A rule made with "Always allow" on Discord. */
export const DISCORD_RULE_TTL = 7 * DAY;
