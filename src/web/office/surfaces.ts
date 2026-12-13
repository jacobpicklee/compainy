// Walls, floors and rugs, in any colour a theme comes up with.
import type { OfficeTheme } from "../../shared/theme.ts";
import { shade } from "./colour.ts";
import type { Box } from "./layout.ts";
import { chance } from "./sky.ts";

type Pen = CanvasRenderingContext2D;
/** A row of joints, with `wide` between them on average. */
function* pieces(width: number, wide: number, random: () => number, start = 0): Generator<[x: number, w: number]> {
  for (let x = start; x < width; ) {
    const w = Math.round(wide * (0.75 + random() * 0.5));
    yield [x, w];
    x += w;
  }
}

/** Fills part of a box, and nothing outside of it. */
const within = (pen: Pen, box: Box) => (x: number, y: number, w: number, h: number, colour: string) => {
  const left = Math.max(0, x), top = Math.max(0, y);
  const right = Math.min(box.w, x + w), bottom = Math.min(box.h, y + h);
  if (right <= left || bottom <= top) return;
  pen.fillStyle = colour;
  pen.fillRect(box.x + left, box.y + top, right - left, bottom - top);
};

/** A wall without its skirting. `low` is where wood panelling starts, for walls that have it. */
export function drawWall(pen: Pen, box: Box, pattern: OfficeTheme["wall"], colour: string, wood: string, low = box.h - 30) {
  const { w, h } = box;
  const put = within(pen, box);
  const random = chance(21);
  put(0, 0, w, h, colour);
  const [light, dark, line] = [shade(colour, 1), shade(colour, -1), shade(colour, -2)];
  const boards = () => {
    put(0, low, w, h - low, shade(wood, -0.6));
    for (let x = 0; x < w; x += 9) {
      put(x, low, 1, h - low, shade(wood, -2.6));
      put(x + 1, low, 1, h - low, shade(wood, 0.6));
    }
    put(0, low - 3, w, 3, shade(wood, 0.8));
    put(0, low - 3, w, 1, shade(wood, 2));
    put(0, low, w, 1, shade(wood, -4));
  };
  if (pattern === "panels") {
    for (let i = 0; i < (w * h) / 26; i++) put(Math.floor(random() * w), Math.floor(random() * h), 2, 1, random() < 0.5 ? shade(colour, -0.4) : shade(colour, 0.4));
    for (let x = 0; x < w; x += 46) {
      put(x - 1, 0, 1, h, shade(colour, -1.6));
      put(x, 0, 4, h, wood);
      put(x, 0, 1, h, shade(wood, 1.6));
      put(x + 3, 0, 1, h, shade(wood, -2.4));
      put(x + 4, 0, 1, h, shade(colour, -1.6));
    }
    boards();
  } else if (pattern === "planks") {
    for (let y = 0, row = 0; y < h; y += 9, row++) {
      const tone = shade(colour, [0, 0.35, -0.3, 0.1][row % 4]!);
      put(0, y, w, 9, tone);
      put(0, y, w, 1, shade(tone, 0.9));
      put(0, y + 8, w, 1, line);
      for (const [x, wide] of pieces(w, 64, random, -Math.round(random() * 50))) {
        put(x, y, 1, 8, line);
        put(x + 3, y + 4, 1, 1, line);
        put(x + wide - 3, y + 4, 1, 1, line);
        put(x + 12, y + 3 + (row % 3), Math.round(wide * 0.3), 1, shade(tone, -0.5));
      }
    }
  } else if (pattern === "bricks") {
    put(0, 0, w, h, shade(colour, -1.4));
    for (let y = 0, row = 0; y < h; y += 5, row++)
      for (let x = row % 2 ? -5 : 0; x < w; x += 10) {
        const tone = shade(colour, random() < 0.16 ? 0.7 : random() < 0.2 ? -0.5 : 0);
        put(x, y, 9, 4, tone);
        put(x, y, 9, 1, shade(tone, 0.5));
      }
  } else if (pattern === "stone") {
    put(0, 0, w, h, shade(colour, -2.2));
    for (let y = 0; y < h; y += 11)
      for (const [x, wide] of pieces(w, 19, random, -Math.round(random() * 14))) {
        const tone = shade(colour, (random() - 0.5) * 1.3);
        put(x + 1, y, wide - 1, 10, tone);
        put(x + 1, y, wide - 2, 1, shade(tone, 1));
        put(x + 2, y + 9, wide - 2, 1, shade(tone, -0.9));
        put(x + 1, y, 1, 1, line);
        put(x + wide - 1, y + 9, 1, 1, line);
        if (random() < 0.4) put(x + 4 + Math.floor(random() * 6), y + 3 + Math.floor(random() * 4), 3, 1, shade(tone, -0.8));
      }
  } else if (pattern === "stripes") {
    for (let x = 0; x < w; x += 14) {
      put(x, 0, 7, h, shade(colour, -0.8));
      put(x + 10, 0, 1, h, shade(colour, 0.6));
    }
    boards();
  } else if (pattern === "tiles") {
    for (let y = -2; y < h; y += 10)
      for (let x = 0; x < w; x += 10) {
        const tone = random() < 0.14 ? shade(colour, random() < 0.5 ? 0.6 : -0.7) : colour;
        put(x, y, 9, 9, tone);
        put(x, y, 9, 1, light);
        put(x, y, 1, 9, light);
        put(x + 9, y, 1, 10, dark);
        put(x, y + 9, 10, 1, dark);
        put(x + 2, y + 2, 2, 1, shade(colour, 2));
      }
  }
}

export function drawFloor(pen: Pen, box: Box, pattern: OfficeTheme["floor"], colour: string) {
  const { w, h } = box;
  const put = within(pen, box);
  const random = chance(33);
  put(0, 0, w, h, colour);
  const line = shade(colour, -0.7);
  if (pattern === "planks") {
    // Lighter towards the windows.
    const near = shade(colour, 0.7);
    for (let y = 0; y < 60; y++) for (let x = (box.y + y) % 2; x < w; x += 2) if (y < 30 || (x + box.y + y) % 4 === 0) put(x, y, 1, 1, near);
    for (let y = 12, row = 0; y < h + 12; y += 12, row++) {
      put(0, y, w, 1, line);
      for (let x = (row % 2) * 24 + 10; x < w; x += 48) put(x, y - 12, 1, 12, line);
    }
  } else if (pattern === "stone") {
    put(0, 0, w, h, shade(colour, -1.3));
    for (let y = 0; y < h; y += 15)
      for (const [x, wide] of pieces(w, 27, random, -Math.round(random() * 20))) {
        const tone = shade(colour, (random() - 0.5) * 0.8);
        put(x + 1, y + 1, wide - 1, 14, tone);
        put(x + 2, y + 1, wide - 3, 1, shade(tone, 0.6));
        for (const [cx, cy] of [[x + 1, y + 1], [x + wide - 1, y + 1], [x + 1, y + 14], [x + wide - 1, y + 14]] as const) put(cx, cy, 1, 1, shade(colour, -1.3));
        if (random() < 0.5) put(x + 5 + Math.floor(random() * 10), y + 5 + Math.floor(random() * 6), 4, 1, shade(tone, -0.5));
      }
  } else if (pattern === "tiles") {
    for (let y = 0, row = 0; y < h; y += 14, row++)
      for (let x = 0, i = 0; x < w; x += 20, i++) {
        const tone = shade(colour, (i + row) % 2 ? 0.55 : -0.45);
        put(x, y, 20, 14, tone);
        put(x, y, 20, 1, shade(tone, 0.5));
        put(x + 19, y, 1, 14, shade(tone, -0.5));
        put(x + 3, y + 3, 4, 1, shade(tone, 0.4));
      }
  } else if (pattern === "carpet") {
    for (let i = 0; i < (w * h) / 9; i++) put(Math.floor(random() * w), Math.floor(random() * h), 1, 1, shade(colour, random() < 0.5 ? 0.5 : -0.5));
    const dot = shade(colour, 0.9);
    for (let y = 8, row = 0; y < h; y += 12, row++) for (let x = row % 2 ? 4 : 16; x < w; x += 24) for (const [dx, dy] of [[0, -1], [-1, 0], [1, 0], [0, 1]] as const) put(x + dx, y + dy, 1, 1, dot);
  } else if (pattern === "grass") {
    for (let i = 0; i < (w * h) / 900; i++) {
      const [x, y, wide] = [Math.floor(random() * w), Math.floor(random() * h), 14 + Math.floor(random() * 30)];
      const tone = shade(colour, random() < 0.5 ? 0.35 : -0.35);
      put(x, y, wide, 5, tone);
      put(x + 3, y - 2, wide - 8, 9, tone);
    }
    for (let i = 0; i < (w * h) / 110; i++) {
      const [x, y] = [Math.floor(random() * w), Math.floor(random() * h)];
      const tone = shade(colour, random() < 0.5 ? 1.2 : -1);
      put(x, y, 1, 3, tone);
      put(x + 2, y + 1, 1, 2, tone);
      if (random() < 0.04) {
        put(x - 1, y - 1, 3, 1, "#f6efdc");
        put(x, y - 2, 1, 3, "#f6efdc");
        put(x, y - 1, 1, 1, "#f0b840");
      }
    }
  } else {
    for (let y = 0, row = 0; y < h; y += 26, row++)
      for (let x = row % 2 ? -20 : 0; x < w; x += 40) {
        const tone = shade(colour, (random() - 0.5) * 0.5);
        put(x, y, 40, 26, tone);
        put(x, y, 40, 1, shade(tone, 0.9));
        put(x, y, 1, 26, shade(tone, 0.6));
        put(x + 39, y, 1, 26, shade(tone, -1.4));
        put(x, y + 25, 40, 1, shade(tone, -1.4));
        for (const [cx, cy] of [[3, 3], [35, 3], [3, 21], [35, 21]] as const) {
          put(x + cx, y + cy, 2, 2, shade(tone, -1));
          put(x + cx, y + cy, 1, 1, shade(tone, 1.5));
        }
      }
  }
}

export function drawRug(pen: Pen, { x, y, w, h }: Box, colour: string, edge: string) {
  pen.fillStyle = shade(colour, 2);
  for (let i = 0; i < w; i += 2) pen.fillRect(x + i, y - 2, 1, h + 4);
  pen.fillStyle = colour;
  pen.fillRect(x, y, w, h);
  pen.fillStyle = shade(colour, -1);
  for (let j = 0; j < h; j++) for (let i = 0; i < w; i++) if ((i + j) % 8 === 0 || (i - j + 800) % 8 === 0) pen.fillRect(x + i, y + j, 1, 1);
  pen.strokeStyle = edge;
  pen.strokeRect(x + 2.5, y + 2.5, w - 5, h - 5);
}
