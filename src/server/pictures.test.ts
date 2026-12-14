import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, readdir, rm, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tempFolder } from "./engine/testing.ts";
import { keepPictures, layOutPictures, pictureFile, PICTURES_FOLDER, readPictures } from "./pictures.ts";
import { png } from "./png.ts";

const PNG = png({ width: 3, height: 2, pixels: new Uint8Array(24) }, 1);
let root: string, home: string, worktree: string, folder: string;
beforeEach(async () => {
  root = tempFolder();
  [home, worktree] = [join(root, "home"), join(root, "worktree")];
  folder = join(worktree, PICTURES_FOLDER);
  await mkdir(folder, { recursive: true });
});
afterEach(() => rm(root, { recursive: true, force: true }));

const put = (name: string, bytes: Uint8Array = PNG) => writeFile(join(folder, name), bytes);
const read = (file: string) => readPictures(worktree, [{ file, caption: "c" }]);
/** A PNG that says it is this large. */
const claims = (width: number, height: number) => {
  const bytes = Buffer.from(PNG);
  bytes.writeUInt32BE(width, 16);
  bytes.writeUInt32BE(height, 20);
  return bytes;
};

test("pictures are kept, and laid out again where an agent can open them", async () => {
  await put("My phone-1.PNG");
  await put("forgotten.png");
  const pictures = await keepPictures(home, worktree, await read("My phone-1.PNG"));
  expect(pictures).toEqual([{ id: expect.any(String), caption: "c", width: 3, height: 2 }]);
  expect(existsSync(folder)).toBe(false);
  expect(PNG.equals(await pictureFile(home, pictures[0]!.id)!.bytes())).toBe(true);

  // An agent may have left a link there, which must not be followed.
  await mkdir(join(root, "outside"));
  await symlink(join(root, "outside"), folder);
  await layOutPictures(home, worktree, pictures);
  expect(await readdir(join(root, "outside"))).toEqual([]);
  expect(PNG.equals(await readFile(join(folder, "mockup-1.png")))).toBe(true);
  await layOutPictures(home, worktree, []);
  expect(existsSync(folder)).toBe(false);
});

test("only plain names of files in the folder are taken", async () => {
  await writeFile(join(worktree, "outside.png"), PNG);
  await put(".hidden.png");
  for (const name of ["../outside.png", "..", ".", "", ".hidden.png", "/etc/passwd", join(worktree, "outside.png"), `${PICTURES_FOLDER}/a.png`, "a\\b.png", "a\0.png", "a.png\n", "a.jpg"]) {
    await expect(read(name)).rejects.toThrow("just the name of a PNG file");
  }
  await expect(read("missing.png")).rejects.toThrow("There is no missing.png in the folder compainy-pictures");
});

test("no symlink is followed, and only real files are read", async () => {
  await writeFile(join(root, "secret.png"), PNG);
  await symlink(join(root, "secret.png"), join(folder, "link.png"));
  await expect(read("link.png")).rejects.toThrow("symlink");
  await mkdir(join(folder, "folder.png"));
  await expect(read("folder.png")).rejects.toThrow("isn't a file");
  expect(Bun.spawnSync(["mkfifo", join(folder, "pipe.png")]).exitCode).toBe(0);
  await expect(read("pipe.png")).rejects.toThrow("isn't a file");

  await rm(folder, { recursive: true });
  await symlink(root, folder);
  await expect(read("secret.png")).rejects.toThrow("symlink");
});

test("only PNGs of a sensible size are taken", async () => {
  const cases: [string, Uint8Array, string][] = [
    ["text.png", Buffer.from("not a picture, but long enough to be one"), "isn't a PNG"],
    ["empty.png", Buffer.alloc(0), "isn't a PNG"],
    ["cut.png", PNG.subarray(0, 20), "isn't a PNG"],
    ["wide.png", claims(10_001, 1), "10001 by 1 pixels"],
    ["flat.png", claims(10, 0), "10 by 0 pixels"],
    ["bomb.png", claims(9000, 9000), "40 million"],
    ["heavy.png", Buffer.concat([PNG, Buffer.alloc(5 * 1024 * 1024)]), "over 5 MB"],
  ];
  for (const [name, bytes, problem] of cases) {
    await put(name, bytes);
    await expect(read(name)).rejects.toThrow(problem);
  }
});
