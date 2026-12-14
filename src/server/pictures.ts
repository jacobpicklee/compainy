// Pictures that agents show the owner. Agents make them with commands in a folder of their
// working folder, and the server copies them into its own. The server runs outside the sandbox,
// so it must not be led to any other file.
import { constants } from "node:fs";
import { copyFile, mkdir, open, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { Picture } from "../shared/types.ts";
import { messageOf } from "./errors.ts";

/** At the top of a working folder. Nothing in it is ever committed. See git.ts. */
export const PICTURES_FOLDER = "compainy-pictures";
export const MAX_MB = 5;
const MAX_SIDE = 10_000;
/** A small file can hold a picture that takes gigabytes to show. */
const MAX_PIXELS = 40_000_000;

/** macOS: no part of the path may be a symlink. Checking that first would leave time to make one. */
const O_NOFOLLOW_ANY = 0x20000000;
/** The second one keeps a named pipe from holding up the server. */
const FLAGS = constants.O_RDONLY | constants.O_NONBLOCK | O_NOFOLLOW_ANY;

const PNG_START = Buffer.from("\x89PNG\r\n\x1a\n\0\0\0\rIHDR", "latin1");

const pathOf = (home: string, id: string) => join(home, "pictures", `${id}.png`);

/** A stored picture, or null if that can't be one's id. */
export const pictureFile = (home: string, id: string) => (/^[\da-f]{8}(-[\da-f]{4}){3}-[\da-f]{12}$/.test(id) ? Bun.file(pathOf(home, id)) : null);

interface Shown {
  picture: Picture;
  bytes: Buffer;
}

/** Reads the pictures an agent names. Throws what the agent can act on. */
export async function readPictures(worktree: string, named: { file: string; caption: string }[]): Promise<Shown[]> {
  const shown: Shown[] = [];
  for (const { file, caption } of named) {
    const bytes = await readPng(worktree, file);
    const [width, height] = [bytes.readUInt32BE(16), bytes.readUInt32BE(20)];
    if (!width || !height || Math.max(width, height) > MAX_SIDE || width * height > MAX_PIXELS) {
      throw new Error(`${file} is ${width} by ${height} pixels. At most ${MAX_SIDE} on a side and ${MAX_PIXELS / 1e6} million in all are possible. Show a part of it, or make it smaller.`);
    }
    shown.push({ picture: { id: crypto.randomUUID(), caption, width, height }, bytes });
  }
  return shown;
}

async function readPng(worktree: string, file: string): Promise<Buffer> {
  if (!/^[\w-][\w .-]*\.png$/i.test(file)) {
    throw new Error(`"${file}" can't be shown. Give just the name of a PNG file in ${PICTURES_FOLDER}, like "phone.png", with only plain letters, digits, spaces, dots and dashes.`);
  }
  const handle = await open(join(worktree, PICTURES_FOLDER, file), FLAGS).catch((error) => {
    const { code } = error as NodeJS.ErrnoException;
    if (code === "ENOENT") throw new Error(`There is no ${file} in the folder ${PICTURES_FOLDER} at the top of your working folder.`);
    if (code === "ELOOP") throw new Error(`${PICTURES_FOLDER}/${file} goes through a symlink. Put the file itself there.`);
    throw new Error(`${file} can't be opened: ${messageOf(error)}`);
  });
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) throw new Error(`${file} isn't a file.`);
    if (stat.size > MAX_MB * 1024 * 1024) throw new Error(`${file} is over ${MAX_MB} MB. Show a part of it, or make it smaller.`);
    const bytes = Buffer.alloc(stat.size);
    await handle.read(bytes, 0, stat.size, 0);
    if (bytes.length < 33 || !bytes.subarray(0, PNG_START.length).equals(PNG_START)) throw new Error(`${file} isn't a PNG file. Save the screenshot as a PNG.`);
    return bytes;
  } finally {
    await handle.close();
  }
}

/** Stores what was read, and removes the folder it came from. */
export async function keepPictures(home: string, worktree: string, shown: Shown[]): Promise<Picture[]> {
  await mkdir(join(home, "pictures"), { recursive: true });
  for (const { picture, bytes } of shown) await writeFile(pathOf(home, picture.id), bytes);
  await rm(join(worktree, PICTURES_FOLDER), { recursive: true, force: true });
  return shown.map(({ picture }) => picture);
}

export const mockupFile = (index: number) => `${PICTURES_FOLDER}/mockup-${index + 1}.png`;

/** Copies an agreed mock-up to where an agent can open it, because the data folder is closed to them. Call while no agent works there. */
export async function layOutPictures(home: string, worktree: string, pictures: Picture[]) {
  await rm(join(worktree, PICTURES_FOLDER), { recursive: true, force: true });
  if (!pictures.length) return;
  await mkdir(join(worktree, PICTURES_FOLDER));
  for (const [i, { id }] of pictures.entries()) await copyFile(pathOf(home, id), join(worktree, mockupFile(i)));
}
