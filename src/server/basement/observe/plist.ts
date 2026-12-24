// Reads property lists, as text (XML) or binary. In the server itself, because every app has one
// and starting plutil for each would cost more than all the rest.

export type Plist = string | number | boolean | Date | Uint8Array | Plist[] | { [key: string]: Plist };
export type Dict = { [key: string]: Plist };

const DEEPEST = 64;

/** Null when it isn't a property list with a dictionary at the top. */
export function parsePlist(bytes: Uint8Array): Dict | null {
  try {
    const buffer = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const value = buffer.toString("latin1", 0, 8) === "bplist00" ? binary(buffer) : xml(buffer.toString("utf8"));
    return isDict(value) ? value : null;
  } catch {
    return null;
  }
}

export const isDict = (value: Plist | undefined): value is Dict => typeof value === "object" && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof Uint8Array);
export const string = (value: Plist | undefined) => (typeof value === "string" ? value : "");
export const number = (value: Plist | undefined) => (typeof value === "number" ? value : 0);
export const strings = (value: Plist | undefined) => (Array.isArray(value) ? value.filter((one) => typeof one === "string") : []);
export const dicts = (value: Plist | undefined) => (Array.isArray(value) ? value.filter(isDict) : []);

/** Reads a file, up to 4 MB of it. Null when it's missing, too big, not allowed or something else. */
export async function readPlist(path: string): Promise<Dict | null> {
  const file = Bun.file(path);
  try {
    if ((await file.stat()).size > 4 * 1024 ** 2) return null;
    return parsePlist(await file.bytes());
  } catch {
    return null;
  }
}

const ENTITIES: Record<string, string> = { lt: "<", gt: ">", amp: "&", quot: '"', apos: "'" };
const plain = (text: string) =>
  text.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|&(#x[0-9a-f]+|#\d+|\w+);/gi, (whole, data?: string, entity?: string) =>
    data !== undefined ? data : entity!.startsWith("#") ? String.fromCodePoint(Number(entity!.slice(1).replace(/^x/i, "0x"))) : (ENTITIES[entity!] ?? whole));

function xml(text: string): Plist {
  const tags = /<!--[\s\S]*?-->|<[?!][^>]*>|<(\/?)(\w+)[^>]*?(\/?)>/g;
  const next = (): { name: string; close: boolean; empty: boolean } => {
    for (let match; (match = tags.exec(text)); ) if (match[2]) return { name: match[2], close: match[1] === "/", empty: match[3] === "/" };
    throw new Error("The property list ends too early.");
  };
  const words = (name: string) => {
    const start = tags.lastIndex;
    const end = text.indexOf(`</${name}>`, start);
    if (end < 0) throw new Error("The property list ends too early.");
    tags.lastIndex = end + name.length + 3;
    return plain(text.slice(start, end));
  };
  const value = ({ name, empty }: { name: string; empty: boolean }, depth: number): Plist => {
    if (depth > DEEPEST) throw new Error("The property list is too deep.");
    if (name === "true" || name === "false") {
      if (!empty) words(name);
      return name === "true";
    }
    if (name === "array") {
      const list: Plist[] = [];
      if (!empty) for (let tag = next(); !tag.close; tag = next()) list.push(value(tag, depth + 1));
      return list;
    }
    if (name === "dict") {
      const dict: Dict = Object.create(null) as Dict;
      if (!empty)
        for (let tag = next(); !tag.close; tag = next()) {
          const key = tag.empty ? "" : words("key");
          dict[key] = value(next(), depth + 1);
        }
      return dict;
    }
    const content = empty ? "" : words(name);
    if (name === "integer" || name === "real") return Number(content);
    if (name === "date") return new Date(content);
    if (name === "data") return Buffer.from(content, "base64");
    return content;
  };
  let first = next();
  if (first.name === "plist") first = next();
  return value(first, 0);
}

function binary(bytes: Buffer): Plist {
  const trailer = bytes.length - 32;
  const [offsetSize, refSize] = [bytes[trailer + 6]!, bytes[trailer + 7]!];
  const [count, top, table] = [8, 16, 24].map((at) => Number(bytes.readBigUInt64BE(trailer + at))) as [number, number, number];
  const uint = (at: number, size: number) => (size > 6 ? Number(bytes.readBigUInt64BE(at + size - 8)) : bytes.readUIntBE(at, size));
  // A small list can name the same big one over and over, so there's a limit on the whole.
  let left = 500_000;
  const read = (index: number, depth: number): Plist => {
    if (index >= count || depth > DEEPEST || --left < 0) throw new Error("The property list is damaged.");
    let at = uint(table + index * offsetSize, offsetSize);
    const [kind, info] = [bytes[at]! >> 4, bytes[at]! & 15];
    at++;
    if (kind === 0) return info === 9;
    if (kind === 1) return info === 3 ? Number(bytes.readBigInt64BE(at)) : uint(at, 2 ** info);
    if (kind === 2) return info === 2 ? bytes.readFloatBE(at) : bytes.readDoubleBE(at);
    if (kind === 3) return new Date(Date.UTC(2001, 0, 1) + bytes.readDoubleBE(at) * 1000);
    if (kind === 8) return uint(at, info + 1);
    let size = info;
    if (info === 15) {
      const width = 2 ** (bytes[at]! & 15);
      size = uint(at + 1, width);
      at += 1 + width;
    }
    if (at + size > bytes.length) throw new Error("The property list is damaged.");
    if (kind === 4) return bytes.subarray(at, at + size);
    if (kind === 5) return bytes.toString("latin1", at, at + size);
    if (kind === 6) return Buffer.from(bytes.subarray(at, at + size * 2)).swap16().toString("utf16le");
    const at2 = (place: number) => read(uint(at + place * refSize, refSize), depth + 1);
    if (kind === 10 || kind === 12) return Array.from({ length: size }, (_, i) => at2(i));
    if (kind === 13) return Object.assign(Object.create(null) as Dict, Object.fromEntries(Array.from({ length: size }, (_, i) => [String(at2(i)), at2(size + i)])));
    throw new Error("The property list has something unknown.");
  };
  return read(top, 0);
}
