// What goes into the logbook, without secrets. Something that looks like one is taken out, and the
// home folder is written as "~".

const SECRETS = [
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  /sk-ant-[A-Za-z0-9_-]{8,}/g,
  /gh[pousr]_[A-Za-z0-9]{20,}/g,
  /xox[abpr]-[A-Za-z0-9-]{8,}/g,
  /\b(AKIA|ASIA)[A-Z0-9]{16}\b/g,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g,
  // A Discord bot's token.
  /\b[MN][A-Za-z0-9_-]{23,25}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}/g,
];
// A name with its value: "password: x", "token=x", "password is x", "--token x", "Bearer x". In a
// sentence, the word after one isn't a value: "the admin password was typed".
const NAMED =
  /(\b(?:password|passwd|secret|token|api[_-]?key|authorization)(?:\s*[=:]\s*|\s+is\s+)(?:(?:bearer|basic)\s+)?|(?:^|\s)--?(?:password|passwd|secret|token|api[_-]?key)(?:\s+|=)|\bbearer\s+)("[^"]*"|\S+)/gi;

export function redact(text: string, home: string): string {
  let safe = home.length > 1 ? text.replaceAll(home, "~") : text;
  for (const secret of SECRETS) safe = safe.replace(secret, "[redacted]");
  return safe.replace(NAMED, "$1[redacted]");
}

/** JSON with its keys in order, so that the same thing is always the same text. */
export function canonical(value: unknown, home = ""): string {
  const plain = (one: unknown): unknown => {
    if (typeof one === "string") return home ? redact(one, home) : one;
    if (Array.isArray(one)) return one.map(plain);
    if (one && typeof one === "object") {
      return Object.fromEntries(Object.entries(one).filter(([, each]) => each !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([key, each]) => [key, plain(each)]));
    }
    return one;
  };
  return JSON.stringify(plain(JSON.parse(JSON.stringify(value ?? null))));
}
