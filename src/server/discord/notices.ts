// Which of the basement's notices are posted now, and which are held back: at night only critical
// ones get through, there are only so many an hour, and the same one isn't told again for a while.
// What was held back is summed up in one message, once there is room.
import type { BasementSettings, Notice } from "../../shared/basement.ts";
import type { Store } from "../store.ts";
import { quoted, since } from "./cards.ts";

const MINUTE = 60_000, HOUR = 60 * MINUTE;
const AGAIN = 6 * HOUR;
/** Also critical ones, in case something goes round in circles. */
const MAX_CRITICAL = 12;
/** Older than this, a warning is no news: it's only summed up. */
export const LATE = 30 * MINUTE;
/** Of those held back longer than this, only the number is told. */
const OLD = 24 * HOUR;
const [MAX_HELD, MAX_LISTED] = [200, 12];

const KEY = "discord:basement:notices";
interface Kept {
  sent: { at: number; level: Notice["level"]; text: string }[];
  held: { at: number; level: Notice["level"]; text: string; times: number }[];
  /** When it was last said that something is held back. */
  toldAt: number;
}

export interface NoticesOptions {
  store: Store;
  settings: () => BasementSettings;
  now: () => number;
  /** `loud` mentions the owner. */
  post: (content: string, loud: boolean) => Promise<void>;
}

export class Notices {
  constructor(private options: NoticesOptions) {}

  private get kept(): Kept {
    return this.options.store.get<Kept>(KEY) ?? { sent: [], held: [], toldAt: 0 };
  }
  private set kept(kept: Kept) {
    this.options.store.set(KEY, kept);
  }

  get anyHeld() {
    return this.kept.held.length > 0;
  }

  async hear({ level, text, at }: Notice) {
    if (level === "info") return;
    const { now, settings } = this.options;
    const { sent, held } = this.kept;
    if (sent.some((other) => other.level === level && other.text === text && now() - other.at < AGAIN)) return;
    const same = held.find((other) => other.level === level && other.text === text);
    if (same) return this.hold(held.map((other) => (other === same ? { ...same, times: same.times + 1 } : other)));
    if (level === "crit" ? this.sentLately("crit") < MAX_CRITICAL : now() - at <= LATE && !this.isQuiet() && this.hasRoom()) return this.post({ level, text, at });
    // The owner wants to hear of critical ones only.
    if (level === "warn" && settings().maxNoticesPerHour === 0) return;
    this.hold([...held, { at, level, text, times: 1 }]);
    const isFull = level === "warn" && !this.isQuiet() && now() - at <= LATE;
    if (!isFull || now() - this.kept.toldAt < HOUR) return;
    await this.options.post("-# That's enough notices for this hour. I'll sum up the others later, and they're all in the basement.", false);
    this.kept = { ...this.kept, toldAt: now() };
  }

  /** Tells what was held back, if it's time. */
  async flush() {
    const { now, post } = this.options;
    for (const one of this.kept.held.filter(({ level }) => level === "crit")) {
      if (this.sentLately("crit") >= MAX_CRITICAL) break;
      await this.post(one);
      this.hold(this.kept.held.filter(({ level, text }) => level !== one.level || text !== one.text));
    }
    const warnings = this.kept.held.filter(({ level }) => level === "warn");
    if (!warnings.length || this.isQuiet() || !this.hasRoom()) return;
    const fresh = warnings.filter(({ at }) => now() - at <= OLD);
    const listed = fresh.slice(-MAX_LISTED);
    const more = warnings.length - listed.length;
    const lines = listed.map(({ text, times, at }) => `- ${quoted(text, 110)}${times > 1 ? ` (${times} times)` : ""} ${since(at)}`);
    await post(["**While I was quiet**", ...lines, ...(more ? [`- ${more} ${listed.length ? "more" : "older ones"}, in the basement`] : [])].join("\n"), false);
    const { sent, held, toldAt } = this.kept;
    this.kept = { toldAt, held: held.filter(({ level }) => level !== "warn"), sent: [...sent, { at: now(), level: "warn", text: "" }] };
  }

  private async post({ level, text, at }: Pick<Notice, "level" | "text" | "at">) {
    const { now, post } = this.options;
    const isOld = now() - at > 5 * MINUTE;
    await post(`**${level === "crit" ? "Critical" : "Warning"}:** ${quoted(text, 1200)}${isOld ? ` ${since(at)}` : ""}`, level === "crit");
    const { sent, ...rest } = this.kept;
    this.kept = { ...rest, sent: [...sent.filter((other) => now() - other.at < AGAIN), { at: now(), level, text }] };
  }

  private hold(held: Kept["held"]) {
    this.kept = { ...this.kept, held: held.slice(-MAX_HELD) };
  }
  private sentLately(level: Notice["level"]) {
    return this.kept.sent.filter((one) => one.level === level && this.options.now() - one.at < HOUR).length;
  }
  private hasRoom() {
    return this.sentLately("warn") < this.options.settings().maxNoticesPerHour;
  }
  private isQuiet() {
    return isQuiet(this.options.settings().quietHours, new Date(this.options.now()));
  }
}

/** Whether these hours, such as "23:00-08:00", are now. By the Mac's clock, and they may go past midnight. */
export function isQuiet(hours: string, now: Date): boolean {
  const [from, to] = hours.split("-").map((time) => time.split(":").map(Number)).map(([h = 0, m = 0]) => h * 60 + m);
  if (from === undefined || to === undefined || from === to) return false;
  const at = now.getHours() * 60 + now.getMinutes();
  return from < to ? at >= from && at < to : at >= from || at < to;
}
