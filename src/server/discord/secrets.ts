// Tells what looks like a password, a key or a token, so that it isn't passed on. From
// mac-commander, where it was tried on what people really write.

const TOKENS = [
  /sk-ant-[A-Za-z0-9_-]{20,}/,
  /sk-[A-Za-z0-9]{32,}/,
  /gh[pousr]_[A-Za-z0-9]{30,}/,
  /github_pat_[A-Za-z0-9_]{40,}/,
  /AKIA[0-9A-Z]{16}/,
  /xox[abprs]-[A-Za-z0-9-]{10,}/,
  // A Discord bot's.
  /[MNO][A-Za-z\d_-]{23,27}\.[\w-]{6}\.[\w-]{27,}/,
  /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/,
  /eyJ[\w-]{10,}\.eyJ[\w-]{10,}\.[\w-]{10,}/,
];
const SPOKEN = /(password|passwd|passphrase|pwd)\s*(is|:|=)\s*\S{4,}/i;

export const looksSecret = (text: string): boolean => SPOKEN.test(text) || TOKENS.some((token) => token.test(text)) || isBare(text);

/** For what is posted. Only tokens: a sentence about a password is no secret. */
export const withoutTokens = (text: string): string => TOKENS.reduce((safe, token) => safe.replace(new RegExp(token, "g"), "[left out]"), text);

/** Little else than one long word with letters, digits and signs that look thrown together. */
function isBare(text: string): boolean {
  const words = text.trim().split(/\s+/);
  return words.length <= 3 && words.some((word) => {
    if (word.length < 24 || /^[/~]|:\/\//.test(word)) return false;
    const kinds = [/\p{Ll}/u, /\p{Lu}/u, /\p{Nd}/u, /[^\p{Ll}\p{Lu}\p{Nd}]/u].filter((kind) => kind.test(word));
    return kinds.length >= 3 && entropy(word) >= 3.8;
  });
}

/** Bits per character. */
function entropy(word: string): number {
  const letters = [...word];
  return Map.groupBy(letters, (letter) => letter).values().reduce((sum, { length }) => sum - (length / letters.length) * Math.log2(length / letters.length), 0);
}
