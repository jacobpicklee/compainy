// The suite's own drawings, in the art's pixels and the style of the rest: a dark line around
// everything, light from the top left, a few tones per material.
import { block, fill, LINE } from "../basement/art.ts";
import { blank, drawn, type Picture } from "../office/art/art.ts";
import { rows } from "../office/art/christmas.ts";
import { mix, shade } from "../office/colour.ts";
import { question } from "../office/paint.ts";
import { worn } from "../office/props.ts";
import { fitted, write } from "../office/street.ts";
import { SIZES, slotAt, type Art, type SuiteLayout } from "./layout.ts";

type Pen = CanvasRenderingContext2D;
const tones = (colour: string) => ({ hi: shade(colour, 1.8), mid: colour, lo: shade(colour, -2) });
const GOLD = { hi: "#fbe7a4", mid: "#dcae48", lo: "#a1762a" };
const WALNUT = tones("#8a4f3a");
const PLUSH = tones("#c2557c");
const CREAM = tones("#ead9bd");
const ROPE = tones("#cfa671");

const kept = new Map<string, Picture>();
/** Draws something once and keeps it. */
function once(key: string, w: number, h: number, draw: (pen: Pen) => void): Picture {
  let canvas = kept.get(key);
  if (!canvas) {
    let pen: Pen;
    [canvas, pen] = blank(w, h);
    draw(pen);
    kept.set(key, canvas);
  }
  return canvas;
}

/** A filled shape, row by row, with a line around it. `at` gives the left and right edge of a row. */
function shape(pen: Pen, y: number, h: number, at: (row: number) => [from: number, to: number], { hi, mid, lo }: { hi: string; mid: string; lo: string }) {
  for (let j = -1; j <= h; j++) {
    const [a, b] = at(Math.min(h - 1, Math.max(0, j)));
    const edge = j < 0 || j === h;
    fill(pen, a - (edge ? 0 : 1), y + j, b - a + (edge ? 0 : 2), 1, LINE);
  }
  for (let j = 0; j < h; j++) {
    const [a, b] = at(j);
    fill(pen, a, y + j, b - a, 1, j === 0 ? hi : j === h - 1 ? lo : mid);
    fill(pen, a, y + j, 1, 1, hi);
    fill(pen, b - 1, y + j, 1, 1, lo);
  }
}
/** Corners cut off by `r`. */
const rounded = (x: number, w: number, h: number, r: number) => (row: number): [number, number] => {
  const near = Math.min(row, h - 1 - row);
  const off = near >= r ? 0 : Math.round(r - Math.sqrt(r * r - (r - near - 0.5) ** 2));
  return [x + off, x + w - off];
};

const PAW = ["..##.##..", "..##.##..", "##.....##", "##.###.##", "..#####..", ".#######.", ".#######.", "..##.##.."];
export function paw(pen: Pen, x: number, y: number, colour: string, size = 1) {
  pen.fillStyle = colour;
  PAW.forEach((row, j) => [...row].forEach((c, i) => c === "#" && pen.fillRect(x + i * size, y + j * size, size, size)));
}

const FACE = worn({
  palette: { "#": LINE, a: "#efe3cf", b: "#d9c5a4", c: "#f0a3b0", w: "#ffffff", g: "#dcae48", h: "#fbe7a4", r: "#7d2f45", s: "#9c4560" },
  frames: [rows(`
    .......g..g..g.......
    .......gg.g.gg.......
    ...##..ghggghg..##...
    ..#aa#.ggggggg.#aa#..
    ..#aca##aaaaa##aca#..
    ..#accaaaaaaaaacca#..
    ..#aaaaabababaaaaa#..
    .#aaaaaababaaaaaaaa#.
    .#aaaaaaaaaaaaaaaaa#.
    .#aaa##aaaaaaa##aaa#.
    .#aaa##aaaaaaa##aaa#.
    .#aaaaaaawcwaaaaaaa#.
    .#acaaaaw###waaaaca#.
    ..#aaaaawwwwwaaaaa#..
    ...#aaaaaaaaaaaaa#...
    ....##rrrrrrrrr##....
    ...#srrrrhgrrrrrr#...
    ..#srrrrrggrrrrrrr#..
    ..#srrrrrrrrrrrrrr#..
    .#srrrrrrrrrrrrrrrr#.
  `)],
});

const DRAWINGS: Partial<Record<Art, (pen: Pen) => void>> = {
  // Wide, with drawers on both sides and a golden paw in the middle.
  desk(pen) {
    block(pen, 3, 12, 106, 32, WALNUT);
    for (const x of [6, 78]) {
      for (const y of [16, 25, 34]) {
        block(pen, x, y, 28, y === 34 ? 8 : 9, tones("#9a5f45"));
        fill(pen, x + 11, y + 4, 6, 1, GOLD.hi);
        fill(pen, x + 11, y + 5, 6, 1, GOLD.lo);
      }
    }
    block(pen, 36, 15, 40, 28, tones("#7a4433"));
    fill(pen, 39, 18, 34, 1, GOLD.mid);
    fill(pen, 39, 39, 34, 1, GOLD.lo);
    fill(pen, 39, 18, 1, 22, GOLD.mid);
    fill(pen, 72, 18, 1, 22, GOLD.lo);
    paw(pen, 47, 21, GOLD.lo, 2);
    paw(pen, 47, 20, GOLD.mid, 2);
    block(pen, 0, 0, 112, 14, tones("#a8694a"));
    for (const [x, y, w] of [[8, 4, 20], [40, 7, 24], [82, 5, 22], [60, 3, 12]] as const) fill(pen, x, y, w, 1, shade("#a8694a", -1));
    fill(pen, 1, 10, 110, 1, GOLD.mid);
    fill(pen, 1, 11, 110, 2, shade("#a8694a", -2.4));
  },
  // The back of it is higher than who sits in it, and has ears.
  chair(pen) {
    for (const [x, tip] of [[5, 7], [29, 36]] as const)
      for (let j = 0; j < 9; j++) {
        const [a, b] = [Math.round(tip - (tip - x) * (j / 8)), Math.round(tip + (x + 10 - tip) * (j / 8))];
        fill(pen, a - 1, 1 + j, b - a + 3, 1, LINE);
        if (j) fill(pen, a, 1 + j, b - a + 1, 1, j > 3 && j < 8 ? PLUSH.hi : PLUSH.mid);
      }
    shape(pen, 9, 47, rounded(3, 38, 47, 8), PLUSH);
    for (let y = 16; y < 52; y += 9) for (let x = y % 2 ? 9 : 14; x < 38; x += 10) {
      fill(pen, x, y, 2, 2, PLUSH.lo);
      fill(pen, x, y, 1, 1, GOLD.hi);
    }
  },
  // Three floors, all wrapped in rope.
  tree(pen) {
    const post = (x: number, y: number, h: number) => {
      block(pen, x, y, 8, h, ROPE);
      for (let j = 2; j < h - 1; j += 3) fill(pen, x + 1, y + j, 6, 1, ROPE.lo);
    };
    const shelf = (x: number, y: number, w: number) => {
      shape(pen, y, 6, rounded(x, w, 6, 2), CREAM);
      fill(pen, x + 2, y + 4, w - 4, 1, PLUSH.mid);
    };
    post(8, 18, 60);
    post(31, 48, 30);
    shelf(5, 12, 36);
    shelf(14, 44, 30);
    // A house to hide in.
    shape(pen, 60, 18, rounded(4, 26, 18, 4), PLUSH);
    shape(pen, 65, 12, rounded(11, 12, 12, 5), { hi: "#3a1f33", mid: "#3a1f33", lo: "#3a1f33" });
    fill(pen, 14, 70, 2, 2, "#ffe27a");
    fill(pen, 18, 70, 2, 2, "#ffe27a");
    shape(pen, 78, 5, rounded(1, 44, 5, 2), CREAM);
    // Something to hit.
    fill(pen, 41, 50, 1, 9, LINE);
    shape(pen, 59, 4, rounded(40, 4, 4, 1), tones("#62b8d8"));
  },
  mirror(pen) {
    // With ears, of course.
    for (const x of [4, 19]) for (let j = 0; j < 6; j++) {
      fill(pen, x + 3 - Math.ceil(j / 2) - 1, j, j + 3, 1, LINE);
      if (j) fill(pen, x + 3 - Math.ceil(j / 2), j, j + 1, 1, GOLD.mid);
    }
    shape(pen, 5, 44, rounded(2, 26, 44, 9), GOLD);
    shape(pen, 9, 36, rounded(6, 18, 36, 7), { hi: "#e8f6fb", mid: "#b9dbe8", lo: "#8fb9cc" });
    for (let j = 0; j < 14; j++) {
      fill(pen, 20 - j, 13 + j, 3, 1, "#e8f6fb");
      if (j < 9) fill(pen, 20 - j, 26 + j, 1, 1, "#e8f6fb");
    }
    fill(pen, 4, 49, 4, 5, LINE);
    fill(pen, 22, 49, 4, 5, LINE);
    fill(pen, 5, 49, 2, 4, GOLD.lo);
    fill(pen, 23, 49, 2, 4, GOLD.lo);
  },
  // The building on a table, with a floor to let.
  model(pen) {
    block(pen, 1, 26, 38, 6, WALNUT);
    for (const x of [3, 33]) block(pen, x, 31, 4, 13, WALNUT);
    block(pen, 9, 3, 22, 24, tones("#a85a48"));
    fill(pen, 8, 2, 24, 3, LINE);
    fill(pen, 9, 3, 22, 1, "#d8c3a0");
    for (const y of [7, 13]) for (const x of [12, 18, 24]) {
      fill(pen, x - 1, y - 1, 5, 5, LINE);
      fill(pen, x, y, 3, 3, y === 7 && x === 18 ? "#f5f1e2" : "#ffd98a");
    }
    fill(pen, 17, 19, 6, 7, LINE);
    fill(pen, 18, 20, 4, 6, "#93a9b8");
    // The sign.
    fill(pen, 33, 12, 1, 14, LINE);
    block(pen, 28, 8, 11, 8, { hi: "#ffffff", mid: "#f5f1e2", lo: "#d9cfb2" });
    fill(pen, 31, 11, 5, 1, "#a12c12");
    fill(pen, 31, 13, 5, 1, "#a12c12");
  },
  cushion(pen) {
    shape(pen, 3, 12, rounded(1, 42, 12, 5), PLUSH);
    shape(pen, 3, 6, rounded(6, 32, 6, 3), tones("#f2c2cd"));
  },
  bowls(pen) {
    for (const [x, inside, colour] of [[1, "#8a5a3a", "#62b8d8"], [17, "#7cc8ec", "#e8a0b4"]] as const) {
      shape(pen, 2, 6, (row) => [x + (row > 2 ? 0 : 1), x + 12 - (row > 2 ? 0 : 1)], tones(colour));
      fill(pen, x + 2, 2, 8, 2, inside);
    }
    fill(pen, 5, 1, 2, 1, "#8a5a3a");
  },
  yarn(pen) {
    shape(pen, 1, 9, rounded(1, 9, 9, 4), tones("#5fb0a4"));
    for (const [x, y, w] of [[3, 3, 5], [2, 5, 5], [4, 7, 5]] as const) fill(pen, x, y, w, 1, "#3d7f77");
    for (const [x, y] of [[10, 9], [11, 10], [12, 9], [13, 9]] as const) fill(pen, x, y, 1, 1, "#5fb0a4");
  },
  portrait(pen) {
    block(pen, 0, 0, 38, 44, GOLD);
    block(pen, 3, 3, 32, 33, { hi: "#2f6150", mid: "#3d7a65", lo: "#2f6150" });
    fill(pen, 5, 5, 28, 14, "#478a73");
    for (const [x, y] of [[1, 1], [35, 1], [1, 41], [35, 41]] as const) fill(pen, x, y, 2, 2, GOLD.hi);
    pen.drawImage(drawn(FACE), 8, 15);
    block(pen, 11, 37, 16, 6, GOLD);
    fill(pen, 13, 39, 12, 1, "#6b4a18");
  },
};

/** One of ours, or null if it's from the office's art. */
export function own(art: Art): Picture | null {
  const draw = DRAWINGS[art];
  return draw ? once(art, ...(SIZES[art] as unknown as [number, number]), draw) : null;
}

/** A cat that tells the time. Its eyes and its tail go from side to side. */
export function clock(hour: number, beat: number): Picture {
  const side = [-1, 0, 1, 0][beat % 4]!;
  const minutes = Math.round((hour % 1) * 12);
  return once(`clock ${Math.floor(hour) % 12} ${minutes} ${side}`, 22, 40, (pen) => {
    const FUR = { hi: "#4a465c", mid: "#2b2838", lo: "#1d1b28" };
    for (let j = 0; j < 12; j++) fill(pen, 10 + Math.round(side * (j / 3.5) ** 1.2), 28 + j, 3, 1, j === 11 ? LINE : FUR.mid);
    for (const x of [3, 14]) for (let j = 0; j < 5; j++) fill(pen, x + 2 - Math.floor(j / 2), j, j + 1, 1, j ? FUR.mid : LINE);
    shape(pen, 4, 11, rounded(3, 16, 11, 4), FUR);
    shape(pen, 14, 15, rounded(2, 18, 15, 6), FUR);
    for (const x of [5, 12]) {
      fill(pen, x, 7, 5, 4, "#ffffff");
      fill(pen, x + 2 + side, 8, 1, 3, LINE);
    }
    fill(pen, 10, 12, 2, 1, "#f0a3b0");
    shape(pen, 16, 11, rounded(5, 12, 11, 5), { hi: "#fffdf3", mid: "#fffdf3", lo: "#d9cfb2" });
    const hand = (turn: number, length: number, colour: string) => {
      for (let i = 0; i <= length; i += 0.5) fill(pen, 10.5 + Math.sin(turn * 2 * Math.PI) * i, 21 - Math.cos(turn * 2 * Math.PI) * i, 1, 1, colour);
    };
    hand((hour % 12) / 12, 2.5, LINE);
    hand(minutes / 12, 4, "#c2557c");
    fill(pen, 9, 14, 4, 2, "#e8668a");
  });
}

/** What's on the desk, besides the cat. `papers` is how many cards wait for the owner. */
export function deskTop(papers: number): Picture {
  const sheets = Math.min(6, papers && papers + 1);
  return once(`desk top ${sheets}`, 112, 34, (pen) => {
    // The tray, with what waits.
    block(pen, 13, 27, 24, 5, GOLD);
    for (let i = 0; i < sheets; i++) {
      const x = 15 + ((i * 5) % 3);
      fill(pen, x - 1, 25 - i * 3, 20, 4, LINE);
      fill(pen, x, 26 - i * 3, 18, 2, i % 2 ? "#e4dcc4" : "#fffdf3");
      if (i === sheets - 1) fill(pen, x + 13, 26 - i * 3, 3, 1, "#d9402a");
    }
    // The sign says who's in charge.
    block(pen, 42, 24, 28, 10, GOLD);
    [["###", "#..", "#..", "#..", "###"], ["###", "#..", "##.", "#..", "###"], ["###", "#.#", "#.#", "#.#", "###"]].forEach((letter, i) =>
      letter.forEach((row, y) => [...row].forEach((c, x) => c === "#" && fill(pen, 48 + i * 6 + x, 26 + y, 1, 1, "#4a3010"))));
    // A mug, still warm.
    block(pen, 72, 23, 9, 9, { hi: "#ffffff", mid: "#fdf3ea", lo: "#d8c3b4" });
    fill(pen, 73, 24, 7, 1, "#6b3f28");
    glyphHeart(pen, 74, 26);
  });
}
const glyphHeart = (pen: Pen, x: number, y: number) => {
  fill(pen, x, y, 2, 2, "#e8668a");
  fill(pen, x + 3, y, 2, 2, "#e8668a");
  fill(pen, x, y + 1, 5, 1, "#e8668a");
  fill(pen, x + 1, y + 2, 3, 1, "#e8668a");
  fill(pen, x + 2, y + 3, 1, 1, "#e8668a");
};

export interface Slot {
  id: string;
  name: string;
  /** The colour of its sign on the street. */
  colour: string;
  /** Cards that wait for the owner. */
  waiting: number;
  paused: boolean;
}

/** The mail slots: every company with its sign, in the order of the building. */
export function drawSlots(layout: Pick<SuiteLayout, "slots" | "shown">, slots: Slot[]): Picture {
  const { w, h } = layout.slots;
  const [canvas, pen] = blank(w, h);
  block(pen, 0, 0, w, h, WALNUT);
  block(pen, 2, 2, w - 4, h - 4, tones("#6d3b2d"));
  write(pen, "Send down", w / 2 + 5, 8, 10, "#f6dc95");
  paw(pen, 9, 4, "#e8a0b4");
  const at = { slots: { ...layout.slots, x: 0, y: 0 } };
  const more = slots.length - layout.shown;
  for (let i = 0; i < Math.max(1, layout.shown + (more ? 1 : 0)); i++) {
    const slot = i < layout.shown ? slots[i] : undefined;
    const { x, y, w: wide, h: high } = slotAt(at, i);
    const colour = slot ? slot.colour : "#d9cfb2";
    fill(pen, x, y, wide, high, LINE);
    fill(pen, x + 1, y + 1, wide - 2, high - 2, "#1f1a28");
    const [text, width] = fitted(slot ? slot.name : more ? `${more} more` : "Nobody yet", 10, wide - 34);
    write(pen, text, x + 5 + width / 2, y + 7, 10, slot?.paused ? mix(colour, "#1f1a28", 0.55) : colour);
    if (slot?.waiting) question(pen, x + wide - 24, y + 3);
    // The brass flap a card goes through.
    if (slot || more) {
      block(pen, x + wide - 19, y + 3, 16, 8, GOLD);
      fill(pen, x + wide - 16, y + 6, 10, 2, LINE);
    }
  }
  return canvas;
}

/** How long a card takes down the pipe. */
export const FALL_MS = 900;
/** The glass pipe through the floor. `fall` is how far a card has gone, from 0 to 1, or null. */
export function drawPipe(pen: Pen, x: number, h: number, fall: number | null, hover: boolean) {
  fill(pen, x, 0, 14, h, hover ? "#fff6c9" : LINE);
  fill(pen, x + 1, 0, 12, h, "#8fc4d6");
  fill(pen, x + 3, 0, 3, h, "#c9e8f1");
  fill(pen, x + 11, 0, 1, h, "#6b9fb3");
  if (fall !== null) {
    const y = Math.round(h - 34 + fall * 40);
    fill(pen, x + 2, y, 10, 14, LINE);
    fill(pen, x + 3, y + 1, 8, 12, "#e8668a");
    fill(pen, x + 3, y + 4, 8, 6, "#fffdf3");
    fill(pen, x + 5, y + 6, 4, 1, "#a9a28c");
  }
  for (const y of [6, h - 48]) block(pen, x - 2, y, 18, 6, GOLD);
  // The mouth, low enough for a cat.
  shape(pen, h - 20, 15, rounded(x - 2, 18, 15, 4), GOLD);
  fill(pen, x + 2, h - 15, 10, 6, LINE);
  fill(pen, x + 3, h - 14, 8, 4, "#2b2838");
  block(pen, x - 4, h - 5, 22, 6, GOLD);
}
