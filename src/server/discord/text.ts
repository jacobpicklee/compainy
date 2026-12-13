// What agents write, in the Markdown that Discord knows.

/** The most Discord takes in one message. */
export const MAX_MESSAGE = 2000;
/** Longer texts are for the website. */
const MAX_TEXT = 9000;

/** Discord has no tables, and only three sizes of headings. */
export function toDiscord(markdown: string): string {
  const out: string[] = [];
  let code = false;
  let table = false;
  for (const line of markdown.replace(/\r\n?/g, "\n").split("\n")) {
    if (/^\s*(```|~~~)/.test(line) && !table) code = !code;
    const row = !code && /^\s*\|.*\|\s*$/.test(line);
    if (row !== table) out.push("```");
    table = row;
    if (code || row) out.push(line);
    else out.push(line.replace(/^#{4,6} +(.+)$/, "**$1**").replace(/^(\s*)[-*] \[ \] /, "$1- ☐ ").replace(/^(\s*)[-*] \[[xX]\] /, "$1- ☑ "));
  }
  if (table) out.push("```");
  return out.join("\n").trim();
}

/** Cuts a text into messages, where possible between paragraphs or lines. Code stays code in every piece. */
export function pieces(markdown: string, max = MAX_MESSAGE): string[] {
  let text = toDiscord(markdown);
  if (text.length > MAX_TEXT) text = `${text.slice(0, MAX_TEXT).trimEnd()}…`;
  const cut = markdown.length > MAX_TEXT;
  const all: string[] = [];
  let open = "";
  while (text) {
    // Room for closing a code block.
    const room = max - 4 - open.length;
    let piece = text;
    if (open.length + text.length > max) {
      const head = text.slice(0, room);
      const at = [head.lastIndexOf("\n\n"), head.lastIndexOf("\n"), head.lastIndexOf(" ")].find((place) => place > room / 3) ?? room;
      piece = text.slice(0, at);
    }
    text = text.slice(piece.length).replace(/^\n+/, "").replace(/^ (?! )/, "");
    let fence = open.trim();
    for (const [, mark] of piece.matchAll(/^\s*((?:```|~~~)[^\n]*)/gm)) fence = fence ? "" : mark!.trim();
    all.push(`${open}${piece}${fence && text ? `\n${fence.slice(0, 3)}` : ""}`);
    open = fence ? `${fence}\n` : "";
  }
  if (cut) all.push("-# There's more. The whole text is on the website.");
  return all;
}

/** The name of a company as Discord writes channels. */
export const channelName = (company: string) =>
  company.toLowerCase().normalize("NFKD").replace(/\p{M}/gu, "").replace(/[^\p{L}\p{N}]+/gu, "-").replace(/^-+|-+$/g, "").slice(0, 90) || "company";
