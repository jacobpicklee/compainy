// The office's drawings, as canvases of one pixel per pixel. art.json is made by build.ts.
import { follow, shade } from "../colour.ts";
import type { Drawing } from "../props.ts";
import data from "./art.json";

type SpriteName = keyof typeof data.sprites;
interface Sprite {
  w: number;
  h: number;
  marks?: Record<string, number[][]>;
  frames: string[];
}
/** Colours for some of a drawing's palette keys. */
export type Paint = Record<string, string>;
export type Picture = HTMLCanvasElement;

const sprites = data.sprites as Record<SpriteName, Sprite>;
const palette = data.palette as Record<string, string>;
const ramps = data.ramps as unknown as Record<string, [of: string, level: number]>;
const NO_PAINT: Paint = {};

function colourOf(key: string, paint: Paint): string | null {
  const ramp = ramps[key];
  const colour = paint[key] ?? (ramp ? shade(paint[ramp[0]] ?? palette[ramp[0]]!, ramp[1]) : palette[key]);
  return colour === undefined || colour === "transparent" ? null : colour;
}

let newCanvas = () => document.createElement("canvas");
/** For drawing outside a browser. See server/discord/face.ts. */
export const drawOn = (make: typeof newCanvas) => void (newCanvas = make);

export function blank(w: number, h: number): [Picture, CanvasRenderingContext2D] {
  const canvas = newCanvas();
  canvas.width = w;
  canvas.height = h;
  return [canvas, canvas.getContext("2d")!];
}

export const framesOf = (name: SpriteName) => sprites[name].frames.length;

const pictures = new Map<string, Picture>();

/** One frame of a drawing. `paint` has to be one of few, because every one is kept. */
export function picture(name: SpriteName, frame = 0, paint = NO_PAINT): Picture {
  const key = `${name} ${frame} ${paint === NO_PAINT ? "" : Object.values(paint).join()}`;
  let canvas = pictures.get(key);
  if (!canvas) {
    const { w, h, frames } = sprites[name];
    let pen: CanvasRenderingContext2D;
    [canvas, pen] = blank(w, h);
    const runs = [...frames[frame % frames.length]!];
    const colours = new Map<string, string | null>();
    for (let i = 0, at = 0; i < runs.length; i += 2) {
      const symbol = runs[i]!;
      if (!colours.has(symbol)) colours.set(symbol, colourOf(symbol, paint));
      const colour = colours.get(symbol);
      // A run may go on in the next row.
      for (let left = runs[i + 1]!.charCodeAt(0) - 0x21; left > 0; ) {
        const x = at % w;
        const n = Math.min(left, w - x);
        if (colour) {
          pen.fillStyle = colour;
          pen.fillRect(x, (at - x) / w, n, 1);
        }
        at += n;
        left -= n;
      }
    }
    pictures.set(key, canvas);
  }
  return canvas;
}

const pages = new WeakMap<Drawing, Picture[]>();

/** One frame of a drawing that came with a theme, or of our own Christmas decorations. */
export function drawn(drawing: Drawing, frame = 0): Picture {
  let frames = pages.get(drawing);
  if (!frames) {
    frames = drawing.frames.map((rows) => {
      const [canvas, pen] = blank(Math.max(1, drawing.w), Math.max(1, drawing.h));
      rows.forEach((row, y) => {
        for (let x = 0; x < row.length; x++) {
          const colour = row[x] === "." ? undefined : drawing.palette[row[x]!];
          if (!colour) continue;
          pen.fillStyle = colour;
          pen.fillRect(x, y, 1, 1);
        }
      });
      return canvas;
    });
    pages.set(drawing, frames);
  }
  return frames[frame % frames.length]!;
}

const repaints = new Map<string, Paint>();

/** Paints wood, cloth or fur in another colour, and keeps the difference between its shades. `keys` starts with the main one. */
export function repaint(keys: string, colour: string): Paint {
  const name = keys + colour;
  let paint = repaints.get(name);
  if (!paint) repaints.set(name, (paint = Object.fromEntries([...keys].map((key) => [key, follow(colour, palette[keys[0]!]!, palette[key]!)]))));
  return paint;
}

// ---- People ----------------------------------------------------------------

export interface Look {
  hair: "bun" | "crop" | "curls" | "long" | "messy" | "mop" | "ponytail" | "shaggy" | "side_part";
  /** Shirt, hair, skin and trousers. */
  paint: Paint;
  wears?: Outfit;
}
/** What somebody has on over everything else, such as a hat. Drawn around the middle of the head. */
export interface Outfit {
  name: string;
  hat?: Drawing;
  /** Goes on the shirt. */
  overalls?: Drawing;
  scarf?: Drawing;
}

/** A person and the line around them. Put `x`, `y` where the middle of their feet should be. */
export interface Figure {
  picture: Picture;
  x: number;
  y: number;
}

export type Pose =
  | "standing" | "walking" | "walking_back" | "walking_coffee" | "holding_coffee" | "seated" | "seated_back"
  | "side_seated" | "back_couch" | "typing" | "typing_back" | "seated_sleeping" | "seated_sleeping_alt";

const LINE = palette["κ"]!;
/** Hair is drawn for a head here. */
const HEAD = [16, 18] as const;
const figures = new Map<string, Figure>();

/** Draws one dark line around everything on the canvas. */
function outline(pen: CanvasRenderingContext2D, w: number, h: number) {
  const { data } = pen.getImageData(0, 0, w, h);
  const filled = (x: number, y: number) => x >= 0 && y >= 0 && x < w && y < h && data[(y * w + x) * 4 + 3]! > 0;
  pen.fillStyle = LINE;
  for (let y = 0; y < h; y++)
    for (let x = 0; x < w; x++)
      if (!filled(x, y) && (filled(x - 1, y) || filled(x + 1, y) || filled(x, y - 1) || filled(x, y + 1))) pen.fillRect(x, y, 1, 1);
}

/** Draws on the shirt and nothing else, so hands and a cup stay in front. */
function onShirt(pen: CanvasRenderingContext2D, { frames: [rows], palette: colours, w }: Drawing, middle: number, top: number, paint: Paint) {
  const shirt = new Set(["B", ...Object.keys(ramps).filter((key) => ramps[key]![0] === "B")].map((key) => colourOf(key, paint)));
  const { width, height } = pen.canvas;
  const { data } = pen.getImageData(0, 0, width, height);
  rows!.forEach((row, y) =>
    [...row].forEach((key, i) => {
      const x = middle - w / 2 + i, at = ((top + y) * width + x) * 4;
      if (key === "." || !shirt.has(`#${[...data.subarray(at, at + 3)].map((part) => part.toString(16).padStart(2, "0")).join("")}`)) return;
      pen.fillStyle = colours[key]!;
      pen.fillRect(x, top + y, 1, 1);
    }),
  );
}

export function person(look: Look, pose: Pose, frame = 0): Figure {
  const { w, h, marks, frames } = sprites[pose];
  frame %= frames.length;
  const key = `${pose} ${frame} ${look.hair} ${Object.values(look.paint).join()} ${look.wears?.name ?? ""}`;
  let figure = figures.get(key);
  if (!figure) {
    const [view, points] = Object.entries(marks!)[0]!;
    const [headX, headY] = points[frame] as [number, number];
    const [canvas, pen] = blank(w + 2, 58);
    const top = 1 + HEAD[1] - headY;
    const hair = (layer: string) => {
      const name = `hair_${look.hair}_${view}_${layer}`;
      if (name in sprites) pen.drawImage(picture(name as SpriteName, 0, look.paint), 1 + headX - HEAD[0], 1);
    };
    hair("behind");
    pen.drawImage(picture(pose, frame, look.paint), 1, top);
    hair("over");
    const { hat, overalls, scarf } = look.wears ?? {};
    if (overalls) onShirt(pen, overalls, 1 + headX, 33, look.paint);
    if (scarf && view !== "crown") pen.drawImage(drawn(scarf), 1 + headX - Math.ceil(scarf.w / 2), 31);
    if (hat) {
      // It goes over any hairstyle, so nothing sticks out on top.
      pen.clearRect(0, 0, canvas.width, 18);
      pen.drawImage(drawn(hat), 1 + headX - 13, 8);
    }
    outline(pen, canvas.width, canvas.height);
    figures.set(key, (figure = { picture: canvas, x: canvas.width / 2, y: top + h }));
  }
  return figure;
}

/** Head and shoulders, for use outside the office. */
export const PORTRAIT = { x: 4, y: 5, size: 26 };
