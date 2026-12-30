// What every room is drawn with: light and dark, shadows on the floor, and a bright line
// around what the pointer is on.
import { blank, type Picture } from "./art/art.ts";
import { mix } from "./colour.ts";
import type { Box } from "./layout.ts";

type Pen = CanvasRenderingContext2D;
export const DARK = "#14141f";

const outlines = new WeakMap<Picture, Picture>();
/** The drawing as a bright shape, to show around what can be clicked. */
export function bright(drawing: Picture): Picture {
  let shape = outlines.get(drawing);
  if (!shape) {
    let pen: Pen;
    [shape, pen] = blank(drawing.width, drawing.height);
    pen.drawImage(drawing, 0, 0);
    pen.globalCompositeOperation = "source-in";
    pen.fillStyle = "#fff6c9";
    pen.fillRect(0, 0, shape.width, shape.height);
    outlines.set(drawing, shape);
  }
  return shape;
}

export function shadow(pen: Pen, middle: number, base: number, w: number) {
  pen.fillStyle = "#00000038";
  pen.fillRect(Math.round(middle - w / 2), Math.round(base) - 2, w, 3);
  pen.fillRect(Math.round(middle - w / 2) + 2, Math.round(base) + 1, w - 4, 1);
}

export const HEART = [".#.#.", "#####", "#####", ".###.", "..#.."];
export function glyph(pen: Pen, rows: string[], x: number, y: number, colour: string, line?: string) {
  const dots = (dx: number, dy: number) => rows.forEach((row, j) => [...row].forEach((c, i) => c === "#" && pen.fillRect(x + i + dx, y + j + dy, 1, 1)));
  if (line) {
    pen.fillStyle = line;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) dots(dx, dy);
  }
  pen.fillStyle = colour;
  dots(0, 0);
}

export interface Light {
  x: number;
  y: number;
  r: number;
  colour: string;
}

/** Sunlight on the floor, below each window. */
export function daylight(pen: Pen, { windows, floor }: { windows: Box[]; floor: number }, night: number, hour: number) {
  pen.globalAlpha = 0.17 * (1 - night / 0.6);
  pen.fillStyle = hour > 15.5 ? "#ffb070" : "#fff3cf";
  for (const { x, w } of windows)
    for (let i = 0; i < 46; i++)
      for (const half of [0, w / 2]) pen.fillRect(Math.round(x + half + i * 0.5) + 3, floor + 4 + i, Math.round(w / 2) - 5, 1);
  pen.globalAlpha = 1;
}

export class Scene {
  /** Drawn on again for every picture. */
  private sheets: [Picture, Pen][] = [];

  protected sheet(i: number, w: number, h: number): [Picture, Pen] {
    const sheet = (this.sheets[i] ??= blank(w, h));
    if (sheet[0].width !== w || sheet[0].height !== h) Object.assign(sheet[0], { width: w, height: h });
    const [, pen] = sheet;
    pen.globalCompositeOperation = "source-over";
    pen.clearRect(0, 0, w, h);
    return sheet;
  }

  /** Draws a room with holes for its windows over what's outside. `draw` returns the lights that are on. */
  protected indoors(pen: Pen, w: number, h: number, dark: number, lamps: boolean, draw: (room: Pen) => Light[]) {
    const [inside, room] = this.sheet(0, w, h);
    const lights = draw(room);
    const [shape, keep] = this.sheet(1, w, h);
    keep.drawImage(inside, 0, 0);
    if (dark > 0.02) {
      const [shades, shadePen] = this.sheet(2, w, h);
      shadePen.fillStyle = mix("#ffffff", lamps ? "#5a5f9a" : "#3c4078", dark);
      shadePen.fillRect(0, 0, w, h);
      for (const light of lights) glow(shadePen, { ...light, r: light.r * 2.2, colour: mix("#ffffff", light.colour, 0.2) }, "ff");
      room.globalCompositeOperation = "multiply";
      room.drawImage(shades, 0, 0);
    }
    room.globalCompositeOperation = "screen";
    // The small ones over what hangs on the wall only take the dark away.
    for (const light of lights) if (light.r > 20) glow(room, light, dark > 0.4 ? "58" : "26");
    room.globalCompositeOperation = "destination-in";
    room.drawImage(shape, 0, 0);
    pen.drawImage(inside, 0, 0);
  }
}

function glow(pen: Pen, { x, y, r, colour }: Light, strength: string) {
  const light = pen.createRadialGradient(x, y, 1, x, y, r);
  light.addColorStop(0, colour + strength);
  light.addColorStop(1, `${colour}00`);
  pen.fillStyle = light;
  pen.fillRect(x - r, y - r, r * 2, r * 2);
}
