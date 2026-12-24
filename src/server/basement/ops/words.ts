// Text for the owner. Names from the Mac can hold anything, so they are cleaned first.
import type { Outcome } from "./types.ts";

export const DAY = 24 * 60 * 60_000;

/** Without control characters and the marks that turn the direction of writing, and not too long. */
export function clean(text: string, max = 300): string {
  const plain = text.replace(/[\t\n\r]/g, " ").replace(/[\p{Cc}\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff\u061c]/gu, "");
  const letters = [...plain];
  return letters.length > max ? `${letters.slice(0, max).join("")}…` : plain;
}

export function size(bytes: number): string {
  if (bytes < 1000) return `${bytes} B`;
  if (bytes < 1e6) return `${Math.round(bytes / 1e3)} KB`;
  if (bytes < 1e9) return `${(bytes / 1e6).toFixed(1)} MB`;
  return `${(bytes / 1e9).toFixed(1)} GB`;
}

export const count = (n: number, one: string, many = `${one}s`): string => `${n} ${n === 1 ? one : many}`;

export const clock = (at: number): string => {
  const date = new Date(at);
  return `${String(date.getHours()).padStart(2, "0")}:${String(date.getMinutes()).padStart(2, "0")}`;
};

export const tilde = (path: string, home: string): string => clean(path === home ? "~" : path.startsWith(`${home}/`) ? `~${path.slice(home.length)}` : path);

export const done = (said: string, more: Partial<Outcome> = {}): Outcome => ({ ok: true, partial: false, said, changed: {}, undo: null, ...more });
export const failed = (said: string, more: Partial<Outcome> = {}): Outcome => ({ ok: false, partial: false, said, why: "failed", changed: {}, undo: null, ...more });
