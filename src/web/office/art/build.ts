// Makes art.json from pixtuoid's sprites (MIT, see LICENSE next to this file):
//   bun src/web/office/art/build.ts <a checkout of github.com/pixtuoid/pixtuoid>
// Only the drawings with four times the detail are used, and not the ones the office has no use for.
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const UNUSED = /^(lobster|christmas_tree|presents|meeting_screen|exit_sign|standing_desk|token_sheet|meeting_chair|desk_chair_|poinsettia|whiteboard)/;
/** The longest run that one character can say. See `runs` and art.ts. */
const LONGEST = 90;

const [checkout] = process.argv.slice(2);
if (!checkout) throw new Error("Give the folder of a pixtuoid checkout.");
const folder = join(checkout, "crates/pixtuoid-scene/sprites/default");
const pack = Bun.TOML.parse(readFileSync(join(folder, "pack.toml"), "utf8")) as {
  palette: Record<string, string>;
  ramps: Record<string, { of: string; level: number }>;
};

interface Sprite {
  w: number;
  h: number;
  /** Named points, such as where the hair goes: one list of [x, y] with an entry for each frame. */
  marks?: Record<string, [number, number][]>;
  frames: string[];
}

/** Pairs of characters: a palette key, and how often it repeats. */
function runs(pixels: string[]): string {
  let text = "";
  for (let i = 0; i < pixels.length; ) {
    let n = 1;
    while (n < LONGEST && pixels[i + n] === pixels[i]) n++;
    text += pixels[i]! + String.fromCharCode(0x21 + n);
    i += n;
  }
  return text;
}

const sprites: Record<string, Sprite> = {};
const natural = new Intl.Collator("en", { numeric: true }).compare;
for (const file of readdirSync(folder).filter((name) => name.endsWith("@4x.sprite")).sort(natural)) {
  const name = file.slice(0, -"@4x.sprite".length);
  if (UNUSED.test(name)) continue;
  // "walking_0" to "walking_7" are the frames of "walking".
  const sprite = (sprites[name.replace(/_\d+$/, "")] ??= { w: 0, h: 0, frames: [] });
  for (const part of readFileSync(join(folder, file), "utf8").split(/^@frame.*$/m).slice(1)) {
    const lines = part.split("\n").map((line) => line.trim()).filter((line) => line && !line.startsWith("# "));
    const rows = lines.filter((line) => !line.startsWith("@")).map((line) => line.split(/\s+/));
    sprite.w = rows[0]!.length;
    sprite.h = rows.length;
    if (rows.some((row) => row.length !== sprite.w)) throw new Error(`${file} isn't a rectangle.`);
    for (const line of lines.filter((line) => line.startsWith("@mark"))) {
      const [, mark, x, y] = line.split(/\s+/);
      ((sprite.marks ??= {})[mark!.replace("head.", "")] ??= []).push([Number(x), Number(y)]);
    }
    sprite.frames.push(runs(rows.flat()));
  }
}

const out = join(import.meta.dir, "art.json");
writeFileSync(out, `${JSON.stringify({
  palette: pack.palette,
  ramps: Object.fromEntries(Object.entries(pack.ramps).map(([key, { of, level }]) => [key, [of, level]])),
  sprites,
}, null, 1)}\n`);
console.log(`${Object.keys(sprites).length} sprites, ${Math.round(Bun.file(out).size / 1024)} KB`);
for (const [name, { w, h, frames }] of Object.entries(sprites)) if (process.argv.includes("--list")) console.log(name, w, h, frames.length);
