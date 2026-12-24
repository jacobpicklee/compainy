import type { Said } from "./api.ts";

const MAX_ATTACHMENT = 200_000;

/** The text of a message, and what in it isn't text. Discord makes a file of what is too long for one. */
export async function read({ text, attachments }: Said): Promise<{ text: string; unread: string[] }> {
  const parts = [text.trim()];
  const unread: string[] = [];
  for (const { name, url, size, isText } of attachments) {
    const content = isText && size <= MAX_ATTACHMENT ? await fetch(url, { signal: AbortSignal.timeout(15_000) }).then((file) => (file.ok ? file.text() : null)).catch(() => null) : null;
    if (content === null) unread.push(`"${name}"`);
    else parts.push(content.trim());
  }
  return { text: parts.filter(Boolean).join("\n\n").slice(0, 100_000), unread };
}

/** What the owner hears about the rest, or null. */
export const aboutUnread = (unread: string[]) => (unread.length ? `I can only pass on text, so ${unread.join(", ")} didn't get through.` : null);
