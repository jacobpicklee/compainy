// Reads property lists, XML and binary: launchd's and the apps' own. In-process, because looking
// at every app would otherwise start `plutil` a few hundred times.
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";

export type Plist = string | number | boolean | Uint8Array | Date | Plist[] | { [key: string]: Plist };
export type Dict = { [key: string]: Plist };

const MAX_DEPTH = 64;

export function parsePlist(bytes: Uint8Array): Plist {
  const start = Buffer.from(bytes.subarray(0, 8)).toString("latin1");
  return start === "bplist00" ? parseBinary(bytes) : parseXml(Buffer.from(bytes).toString("utf8"));
}

/** The dictionary in a small regular file, or null when it can't be read. Never follows a link. */
export function readPlist(path: string, max = 4 << 20): Dict | null {
  try {
    const value = parsePlist(readSmall(path, max));
    return isDict(value) ? value : null;
  } catch {
    return null;
  }
}

export const isDict = (value: Plist | undefined): value is Dict =>
  typeof value === "object" && !Array.isArray(value) && !(value instanceof Date) && !(value instanceof Uint8Array);

export const textOf = (value: Plist | undefined): string => (typeof value === "string" ? value : "");

export function readSmall(path: string, max: number): Buffer {
  // Not blocking: a pipe with that name would otherwise hold up the whole server.
  const file = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const { size, isFile } = ((stat) => ({ size: stat.size, isFile: stat.isFile() }))(fstatSync(file));
    if (!isFile || size > max) throw new Error("Not a small file.");
    const bytes = Buffer.alloc(size);
    let read = 0;
    while (read < size) {
      const count = readSync(file, bytes, read, size - read, read);
      if (count === 0) break;
      read += count;
    }
    return bytes.subarray(0, read);
  } finally {
    closeSync(file);
  }
}

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" };
const unescape = (text: string) =>
  text.replace(/&(?:#x([0-9a-f]+)|#(\d+)|(\w+));/gi, (all, hex, decimal, name) =>
    name ? (ENTITIES[name] ?? all) : String.fromCodePoint(parseInt(hex ?? decimal, hex ? 16 : 10)),
  );

function parseXml(xml: string): Plist {
  const token = /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!DOCTYPE[^>]*>|<(\/?)(\w+)[^>]*?(\/?)>/g;
  let at = 0;
  const next = (): { close: boolean; name: string; empty: boolean } => {
    for (;;) {
      token.lastIndex = at;
      const match = token.exec(xml);
      if (!match) throw new Error("The property list ends too early.");
      at = token.lastIndex;
      if (match[2]) return { close: match[1] === "/", name: match[2], empty: match[3] === "/" };
    }
  };
  /** The text up to the end of this element. */
  const text = (name: string): string => {
    const end = xml.indexOf(`</${name}>`, at);
    if (end < 0) throw new Error("The property list ends too early.");
    const raw = xml.slice(at, end);
    at = end + name.length + 3;
    return raw.replace(/<!\[CDATA\[([\s\S]*?)\]\]>|([^<]+)/g, (_, data, plain) => data ?? unescape(plain));
  };
  const value = (tag: ReturnType<typeof next>, depth: number): Plist => {
    if (tag.close || depth > MAX_DEPTH) throw new Error("The property list is broken.");
    switch (tag.name) {
      case "true":
      case "false":
        if (!tag.empty) text(tag.name);
        return tag.name === "true";
      case "string":
        return tag.empty ? "" : text("string");
      case "integer":
      case "real":
        return Number(text(tag.name).trim());
      case "date":
        return new Date(text("date").trim());
      case "data":
        return tag.empty ? new Uint8Array() : new Uint8Array(Buffer.from(text("data"), "base64"));
      case "array": {
        const list: Plist[] = [];
        if (tag.empty) return list;
        for (let item = next(); !(item.close && item.name === "array"); item = next()) list.push(value(item, depth + 1));
        return list;
      }
      case "dict": {
        const dict: Dict = Object.create(null);
        if (tag.empty) return dict;
        for (let item = next(); !(item.close && item.name === "dict"); item = next()) {
          if (item.close || item.name !== "key") throw new Error("The property list is broken.");
          const key = item.empty ? "" : text("key");
          dict[key] = value(next(), depth + 1);
        }
        return dict;
      }
    }
    throw new Error("The property list is broken.");
  };
  const root = next();
  if (root.name !== "plist") throw new Error("Not a property list.");
  return value(next(), 0);
}

function parseBinary(bytes: Uint8Array): Plist {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = data.length - 32;
  if (end < 8) throw new Error("The property list ends too early.");
  const [offsetSize, refSize] = [data[end + 6]!, data[end + 7]!];
  const [count, top, table] = [8, 16, 24].map((offset) => Number(data.readBigUInt64BE(end + offset))) as [number, number, number];
  const number = (at: number, size: number): number => {
    if (size <= 6) return data.readUIntBE(at, size);
    return Number(data.readBigInt64BE(at + size - 8));
  };
  const read = (index: number, depth: number): Plist => {
    if (index >= count || depth > MAX_DEPTH) throw new Error("The property list is broken.");
    let at = number(table + index * offsetSize, offsetSize);
    const marker = data.readUInt8(at++);
    const [kind, info] = [marker >> 4, marker & 15];
    /** How long it is: in the marker, or in an integer after it. */
    const length = (): number => {
      if (info < 15) return info;
      const size = 1 << (data.readUInt8(at++) & 15);
      const value = number(at, size);
      at += size;
      return value;
    };
    const slice = (size: number): Buffer => {
      if (at + size > end) throw new Error("The property list ends too early.");
      return data.subarray(at, at + size);
    };
    const refs = (size: number): number[] => {
      slice(size * refSize);
      return Array.from({ length: size }, (_, i) => number(at + i * refSize, refSize));
    };
    switch (kind) {
      case 0:
        return marker === 9;
      case 1:
        return number(at, 1 << info);
      case 2:
        return info === 2 ? data.readFloatBE(at) : data.readDoubleBE(at);
      case 3:
        // Seconds since 2001.
        return new Date((data.readDoubleBE(at) + 978_307_200) * 1000);
      case 4:
        return new Uint8Array(slice(length()));
      case 5: {
        const size = length();
        return slice(size).toString("latin1");
      }
      case 6: {
        const size = length() * 2;
        return Buffer.from(slice(size)).swap16().toString("utf16le");
      }
      case 8:
        return number(at, info + 1);
      case 10:
        return refs(length()).map((ref) => read(ref, depth + 1));
      case 13: {
        const size = length();
        const keys = refs(size);
        at += size * refSize;
        const values = refs(size);
        const dict: Dict = Object.create(null);
        keys.forEach((key, i) => (dict[textOf(read(key, depth + 1))] = read(values[i]!, depth + 1)));
        return dict;
      }
    }
    throw new Error("The property list is broken.");
  };
  return read(top, 0);
}
