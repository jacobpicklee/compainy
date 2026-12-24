// Every reason the policy gives, in words for the owner. The code goes into the logbook, the
// words to the room, to Discord and to the tech.

const REASONS = {
  // Allowed.
  OK_READ: "It only looks.",
  OK_T1_READ: "You started this, so the tech may look at the screen.",
  OK_OWNER: "You started this in the basement.",
  OK_RULE: "Allowed by your rule: {rule}.",
  OK_AUTOPILOT: "On autopilot, safe actions run by themselves. Undo is in the logbook.",
  OK_RECHECK: "Checked again just before it ran.",

  // Refused before anything else.
  E_UNKNOWN_ACTION: "The basement has no action called “{name}”.",
  E_INVALID_PARAMS: "That can't be done like this: {detail}",
  E_TOO_MANY: "A work order can hold at most {n} things.",
  E_EMPTY: "There is nothing in this work order.",
  E_DUPLICATE: "This is in the same work order twice.",
  E_MIXED: "What needs the admin password goes on a work order of its own.",
  OWNER_ONLY: "Only you can do this, with Undo in the logbook.",
  PAUSED: "The basement is paused, so nothing runs.",

  // Forbidden.
  T3_SELF: "The basement never touches compAIny's own data, program or service.",
  T3_SECRETS: "The basement never touches keys, passwords, mail or browser profiles.",
  T3_PATH_SCOPE: "That is outside the folders the basement may clean or move.",
  T3_SYSTEM_PATH: "That is part of macOS. The basement leaves it alone.",

  // Protected.
  PROTECTED: "{target} is protected: {reason}.",
  PROTECTED_OVERRIDABLE: "{target} is protected: {reason}. You can do it anyway, once, in the basement.",
  PROTECTED_BUILD: "A protected build is using this right now: {cache}. Try again when it's done.",

  // The admin password.
  SUDO_LOCKED: "The admin password was wrong 3 times, so it's locked until {time}.",
  SUDO_UNREADABLE: "The count of wrong admin passwords can't be read, so nothing that needs the password runs.",
  SUDO_NO_PASSWORD: "sudo on this Mac runs without a password, so typing one wouldn't prove it's you. Remove the NOPASSWD rule to use this.",
  SUDO_NOT_ADMIN: "This account isn't an admin of the Mac, so this can't be done.",
  SUDO_BUSY: "Something else that needs the admin password is running.",

  // Waits for the owner.
  ASK_TIER: "This needs your yes.",
  ASK_OBSERVE: "The tech only watches right now (Observe), so this needs your yes.",
  ASK_RULE: "Your rule wants you to be asked: {rule}.",
  ASK_LOCAL_ONLY: "This can only be approved in the basement.",
  ASK_LOOPBACK: "This can only be approved in the basement on the Mac itself, not over Tailscale.",
  ASK_ADMIN: "This needs your admin password, in the basement.",
  ASK_T1_READ: "You didn't start this, so looking at the screen needs your yes.",
  ASK_DAY_AUTO: "Over {n} things ran by themselves today, so this one needs you.",
  ASK_RULE_DAY: "This rule already ran {n} times today: {rule}.",
  ASK_BYTES: "This would make it more than 20 GB removed in a day, so it can only be approved in the basement.",

  // Refused by the mode, a rule or a limit.
  OBSERVE_NO_RULES: "The tech only watches right now (Observe), so rules don't run.",
  RULE_ADMIN: "A rule can't do what needs the admin password.",
  RULE_DENY: "Your rule says so: {rule}.",
  RUN_ACTIONS: "The tech already did {n} things in this turn.",
  RUN_PENDING: "{n} work orders of this turn already wait for you.",
  MODE_PLACE: "Autopilot can only be turned on in the basement.",
  MODE_OWNER: "Only you can change how much the tech may do.",

  // Something changed between the yes and the doing.
  STALE_PROTECTED: "It became protected in the meantime, so nothing was done.",
  STALE_PROCESS: "The process ended or started again in the meantime, so nothing was done.",
  STALE_FILE: "The file changed in the meantime, so it was left alone.",
  STALE_LAUNCH: "The startup item changed in the meantime, so it was left alone.",
  STALE_SNAPSHOT: "The snapshot isn't there any more, so nothing was deleted.",
  INTERRUPTED: "compAIny restarted while this ran. Look at the result, and approve it again if needed.",

  // Answers.
  EXPIRED: "This work order has expired.",
  STALE_ORDER: "This work order has changed. Look at it again.",
  ANSWERED: "This work order was already answered: {state}.",
  BAD_ITEM: "This work order has no such item.",
  WRONG_PLACE: "This can only be approved in the basement.",
  WRONG_BROWSER: "This can only be approved in the basement on the Mac itself, not over Tailscale.",
  PAUSED_NO_YES: "The basement is paused, so nothing can be approved. Saying no still works.",
  PASSWORD_NEEDED: "This needs your admin password.",
  ALWAYS_ONE: "“Always allow” is for one thing at a time.",
  ALWAYS_REFUSED: "This can't be allowed for good. It needs your yes each time.",

  // Rules.
  RULE_INVALID: "This rule isn't right: {detail}",
  RULE_WILDCARD: "A rule is about one action, never about all of them.",
  RULE_FORBIDDEN: "No rule can be about something that is forbidden.",
  RULE_SELF: "No rule can be about compAIny itself.",
  RULE_PROTECTED: "{target} is protected, so no rule can act on it.",
  RULE_LOCAL_ONLY: "This can only be approved in the basement, so no rule can allow it.",
  RULE_NOT_AUTO: "No rule can allow this. It needs your yes each time.",
  RULE_UNPINNED: "A rule that allows something has to say exactly what: {params}.",
  RULE_CONDITION: "A rule's conditions can be 3 deep, with at most 10 checks.",
  RULE_EXPIRED: "That time has passed already.",
  RULE_PLACE: "On Discord, a rule can only allow exactly the same thing again, for 7 days.",
  RULE_TRIGGER: "This can't be started that way.",
  RULE_DUPLICATE: "There is already the same rule.",
  RULE_OWNER: "Only you can turn a rule on, in the basement.",
} as const;

export type Reason = keyof typeof REASONS;
export const REASON_CODES = Object.keys(REASONS) as Reason[];

/** How much of one text from outside fits into a sentence. */
export const MAX_NAME = 80;

// Text that nobody can see, or that turns the order of letters around: control characters, bidi
// and zero-width ones, line separators, half characters.
const UNSEEN = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Cs}\uFFFD]/u;
const UNSEEN_ALL = new RegExp(UNSEEN.source, "gu");
export const hasUnseen = (text: string) => UNSEEN.test(text);

/** Tags with which only the server speaks to the tech. */
export const RESERVED_TAGS = ["basement_event", "owner_message", "untrusted"] as const;
// Also with a lookalike of "<", or "<" written as an entity.
const RESERVED = new RegExp(String.raw`(?:<|&lt;?|&#0*60;?|&#x0*3c;?|[\uFF1C\uFE64\u2039\u3008\u2329\u276E\u02C2])(\s*/?\s*)(${RESERVED_TAGS.join("|")})`, "giu");

/** Makes text from outside (a file's or an app's name) safe to put into a sentence. */
export function clean(text: string, max = MAX_NAME): string {
  const seen = text.replace(/[\n\t]/g, " ").replace(UNSEEN_ALL, "").replace(RESERVED, "&lt;$1$2");
  const letters = [...seen];
  return letters.length > max ? `${letters.slice(0, max - 1).join("")}…` : seen;
}

/** The same for a longer text, which keeps its lines and its length. */
export const tame = (text: string): string => text.replace(UNSEEN_ALL, (letter) => (letter === "\n" || letter === "\t" ? letter : "")).replace(RESERVED, "&lt;$1$2");

/** The sentence for a reason. The values may come from outside. */
export function say(code: Reason, values: Record<string, string | number> = {}): string {
  return REASONS[code].replace(/\{(\w+)\}/g, (_, key: string) => {
    const value = String(values[key] ?? "?");
    // A detail is a sentence of the policy's own, and ends as one. The others stand inside a sentence.
    return key === "detail" ? clean(value, 300) : clean(value, key === "rule" || key === "reason" ? 160 : MAX_NAME).replace(/[.\s]+$/, "");
  });
}
