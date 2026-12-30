// The suite as seen from the street: the owner at the desk, and the cats at the windows.
import type { Look } from "../office/art/art.ts";
import { person as figureOf } from "../office/art/art.ts";
import { petHat } from "../office/christmas.ts";
import type { Box } from "../office/layout.ts";
import { own } from "./art.ts";
import { catPicture, flipped } from "./paint.ts";

type Pen = CanvasRenderingContext2D;
/** Which cat is at which window, and how high up. */
const SITTING = [[2, 0.1, 25, "sit"], [3, 0.3, 46, "sleep"], [4, 0.7, 46, "sit"], [1, 0.9, 46, "sleep"]] as const;

export const penthouse = (look: Look) => (pen: Pen, { x, y, w, h }: Box, now: number, christmas: boolean) => {
  pen.save();
  pen.beginPath();
  pen.rect(x, y, w, h);
  pen.clip();
  const middle = Math.round(x + w / 2);
  pen.drawImage(own("tree")!, Math.round(x + w * 0.1) - 23, y + 11);
  pen.drawImage(own("chair")!, middle - 22, y - 2);
  const figure = figureOf(look, "seated");
  pen.drawImage(figure.picture, Math.round(middle - figure.x), Math.round(y + 47 - figure.y));
  pen.drawImage(own("desk")!, middle - 56, y + 36);
  const cat = (i: number, at: number, feet: number, doing: "walk" | "sit" | "sleep", walked = 0, west = false) => {
    const [art, drawing] = catPicture(i, { doing, walked }, Math.floor(now / 700) + i);
    flipped(pen, west, at, drawing.width, (left) => {
      const top = y + feet - drawing.height;
      pen.drawImage(drawing, left, top);
      if (!christmas) return;
      const { hat, x: dx, y: dy } = petHat(art, drawing, 1);
      pen.drawImage(hat, left + dx, top + dy);
    });
  };
  for (const [i, share, feet, doing] of SITTING) cat(i, x + w * share, feet, doing, 0, share > 0.5);
  // The first one is on its rounds, there and back.
  const way = w + 60;
  const gone = (now / 60) % (way * 2);
  cat(0, x - 30 + (gone < way ? gone : way * 2 - gone), 47, "walk", gone, gone > way);
  pen.restore();
};
