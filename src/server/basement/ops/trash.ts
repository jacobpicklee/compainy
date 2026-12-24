// Moving files to the Trash, and putting them back from there.
import { dirname, join } from "node:path";
import { Refusal, messageOf } from "../../errors.ts";
import type { ActionParams, PutBack } from "../policy/index.ts";
import { canonical, changed, exists, isFolder, look, measured, realFolder, sameThing, sensitive, within, withinFold, type Seen } from "./files.ts";
import { renameExclusive } from "./system.ts";
import type { Kind, Mac, Undo } from "./types.ts";
import { count, DAY, done, failed, size, tilde } from "./words.ts";

/** Folders of the home folder that are never moved as a whole. */
const TOO_BROAD = ["Desktop", "Documents", "Downloads", "Library", "Movies", "Music", "Pictures", "Public", "Applications"];

export const forbidden = (message: string) => new Refusal(message, 403);

/** compAIny's own data, inside it or around it. */
export const isOwnData = (mac: Mac, path: string): boolean =>
  [mac.data, realFolder(mac.data), join(realFolder(mac.home), ".compainy")].some((folder) => withinFold(path, folder) || withinFold(folder, path));

export const expand = (path: string, home: string): string => (path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path);

/** The real path of something in the home folder that may go to the Trash. Throws a Refusal for the rest. */
export function trashable(mac: Mac, given: string): string {
  const path = canonical(expand(given, mac.home));
  const home = realFolder(mac.home);
  const name = tilde(given, mac.home);
  if (!path) throw new Refusal(`${name} isn't there.`, 404);
  // Before asking whether it exists: a list of names is enough to refuse.
  if (sensitive(path)) throw forbidden(`${name} belongs to your mail, messages, passwords, keys or cloud files. The basement never touches those.`);
  if (!within(path, home)) throw forbidden(`${name} is outside your home folder.`);
  if (isOwnData(mac, path)) throw forbidden(`${name} is part of compAIny's own data.`);
  const [first, ...rest] = path.slice(home.length + 1).split("/");
  if (path === home || (rest.length === 0 && TOO_BROAD.some((folder) => folder.toLowerCase() === first!.toLowerCase()))) {
    throw new Refusal(`${name} is too much to move to the Trash at once.`);
  }
  if (first!.toLowerCase() === ".trash") throw new Refusal(`${name} is in the Trash already.`);
  return path;
}

/** Moves exactly what was recorded, and makes sure that it is what arrived. Throws when it isn't. */
export async function moveToTrash(mac: Mac, was: Seen): Promise<PutBack> {
  if (canonical(was.path) !== was.path || !sameThing(was, look(was.path))) throw new Error("it changed right before the move");
  const at = await mac.helper.trash(was.path);
  if (!at) throw new Error("macOS didn't say where it went");
  const arrived = look(at);
  // Without Full Disk Access the Trash can't always be looked into. Then it's enough that it left.
  if (arrived ? !sameThing(was, arrived) : exists(was.path)) throw new Error("something else arrived in the Trash");
  return { original: was.path, trashPath: at, dev: Number(was.dev), ino: Number(was.ino) };
}

export const putBack = (mac: Mac, items: PutBack[]): Undo => ({
  label: items.length === 1 ? `Put ${tilde(items[0]!.original, mac.home)} back` : `Put ${items.length} things back`,
  request: { action: "files_put_back", params: { items } },
  until: mac.now() + 90 * DAY,
  admin: false,
});

export const filesTrash: Kind<ActionParams["files_trash"], Seen[]> = {
  admin: false,

  async prepare(mac, { paths }) {
    const was: Seen[] = [];
    for (const given of paths) {
      const path = trashable(mac, given);
      if (was.some((other) => within(path, other.path) || within(other.path, path))) throw new Refusal(`${tilde(given, mac.home)} is in there twice.`);
      const seen = look(path);
      if (!seen) throw new Refusal(`${tilde(given, mac.home)} isn't there.`, 404);
      was.push(await measured(seen, mac.walker, 10_000));
    }
    const bytes = was.reduce((sum, item) => sum + item.bytes, 0);
    const names = was.map((item) => tilde(item.path, mac.home) + (item.link === null ? "" : ` (only the link, not ${tilde(item.link, mac.home)})`));
    const unsure = was.some((item) => item.type === "folder" && item.entries === null);
    return {
      text: was.length === 1 ? `Move ${names[0]} to the Trash` : `Move ${was.length} things to the Trash`,
      detail: `${names.join("\n")}\n${unsure ? "At least " : ""}${size(bytes)}`,
      impact: "It stays in the Trash until you empty it. The space is free only then.",
      undo: "It can be put back until the Trash is emptied.",
      frees: bytes,
      targets: was.map(({ path }) => ({ kind: "path", path })),
      facts: {},
      was,
    };
  },

  async check(mac, { was }) {
    for (const item of was) {
      const why = await changed(item, mac.walker);
      if (why) return `${tilde(item.path, mac.home)}: ${why}.`;
    }
    return null;
  },

  async run(mac, { was }, { beforeStep }) {
    const moved: PutBack[] = [];
    const errors: string[] = [];
    let bytes = 0;
    let stopped = false;
    for (const item of was) {
      try {
        beforeStep?.();
      } catch (error) {
        errors.push(messageOf(error));
        stopped = true;
        break;
      }
      try {
        moved.push(await moveToTrash(mac, item));
        bytes += item.bytes;
      } catch (error) {
        errors.push(`${tilde(item.path, mac.home)}: ${messageOf(error)}.`);
      }
    }
    const more = { changed: { trashed: bytes, paths: moved.map(({ original }) => original) }, undo: moved.length > 0 ? putBack(mac, moved) : null };
    if (errors.length === 0) return done(`${moved.length === 1 ? tilde(moved[0]!.original, mac.home) : count(moved.length, "thing")} went to the Trash (${size(bytes)}). The space is free once you empty it.`, more);
    return failed(`${moved.length} of ${was.length} went to the Trash. ${errors.join(" ")}`, { ...more, partial: moved.length > 0, why: stopped ? "stopped" : "failed" });
  },

  async settled(_mac, { was }) {
    const there = was.filter((item) => sameThing(item, look(item.path))).length;
    // Where it went is only known from the answer, so a move that was cut off can't be undone from here.
    return there === was.length ? "not done" : there === 0 ? "done" : "unknown";
  },
};

/** The numbers are text where the disk was looked at, because they could be too big. */
const isThat = ({ dev, ino }: PutBack, now: Seen | null) => sameThing({ dev: String(dev), ino: String(ino) }, now);

/** Why it can't go back, or null. */
function blocked(item: PutBack): string | null {
  const now = look(item.trashPath);
  if (!now) return "it isn't in the Trash any more";
  if (!isThat(item, now)) return "what is in the Trash isn't what the basement moved there";
  if (exists(item.original)) return "something else is in its old place now";
  if (!isFolder(dirname(item.original))) return "the folder it was in is gone";
  return null;
}

export const filesPutBack: Kind<ActionParams["files_put_back"], PutBack[]> = {
  admin: false,

  async prepare(mac, { items }) {
    const home = realFolder(mac.home);
    const was = items.map((item): PutBack => {
      const [from, at] = [canonical(item.original), canonical(item.trashPath)];
      const name = tilde(item.original, mac.home);
      if (!from) throw new Refusal(`${name}: the folder it was in is gone.`);
      const shared = "/Users/Shared";
      if ((!within(from, home) || from === home) && !(within(from, shared) && from !== shared)) throw forbidden(`${name} is outside your home folder.`);
      if (sensitive(from) || isOwnData(mac, from)) throw forbidden(`The basement puts nothing into ${name}.`);
      if (!at || !within(at, join(home, ".Trash")) || at === join(home, ".Trash")) throw new Refusal(`${name} isn't in the Trash any more.`, 404);
      const why = blocked({ ...item, original: from, trashPath: at });
      if (why) throw new Refusal(`${name}: ${why}.`);
      return { ...item, original: from, trashPath: at };
    });
    return {
      text: was.length === 1 ? `Put ${tilde(was[0]!.original, mac.home)} back` : `Put ${was.length} things back from the Trash`,
      detail: was.map(({ original }) => tilde(original, mac.home)).join("\n"),
      impact: "It goes back to where it was. Nothing is overwritten.",
      undo: "It can be moved to the Trash again.",
      frees: null,
      targets: was.map(({ original }) => ({ kind: "path", path: original })),
      facts: {},
      was,
    };
  },

  async check(mac, { was }) {
    for (const item of was) {
      const why = canonical(item.original) === item.original && canonical(item.trashPath) === item.trashPath ? blocked(item) : "its path leads somewhere else now";
      if (why) return `${tilde(item.original, mac.home)}: ${why}.`;
    }
    return null;
  },

  async run(mac, { was }) {
    const back: string[] = [];
    const errors: string[] = [];
    for (const item of was) {
      const why = blocked(item) ?? (renameExclusive(item.trashPath, item.original) ? null : "macOS couldn't move it");
      if (why) errors.push(`${tilde(item.original, mac.home)}: ${why}.`);
      else back.push(item.original);
    }
    const undo: Undo | null = back.length > 0 ? { label: "Move it to the Trash again", request: { action: "files_trash", params: { paths: back } }, until: null, admin: false } : null;
    const more = { changed: { paths: back }, undo };
    if (errors.length === 0) return done(back.length === 1 ? `${tilde(back[0]!, mac.home)} is back.` : `${back.length} things are back where they were.`, more);
    return failed(`${back.length} of ${was.length} went back. ${errors.join(" ")}`, { ...more, partial: back.length > 0 });
  },

  async settled(_mac, { was }) {
    const back = was.filter((item) => isThat(item, look(item.original))).length;
    return back === was.length ? "done" : back === 0 && was.every((item) => isThat(item, look(item.trashPath))) ? "not done" : "unknown";
  },
};
