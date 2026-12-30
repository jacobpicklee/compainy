// Draws the suite, one whole picture at a time, at the size of the art.
import type { Look, Picture } from "../office/art/art.ts";
import { drawn, framesOf, person as figureOf, picture } from "../office/art/art.ts";
import { decoration, petHat, TWINKLE_MS, TWINKLES, wallDecorations } from "../office/christmas.ts";
import type { Box } from "../office/layout.ts";
import { coatOf, paintFor, styleOf } from "../office/looks.ts";
import { drawRoom, question } from "../office/paint.ts";
import { bright, daylight, glyph, HEART, Scene, shadow, type Light } from "../office/scene.ts";
import { drawClouds, drawSnow, nightAt, outside, type Outside } from "../office/sky.ts";
import { clock, deskTop, drawPipe, drawSlots, FALL_MS, own, paw, type Slot } from "./art.ts";
import type { Cat, Cats } from "./cats.ts";
import type { SuiteLayout } from "./layout.ts";
import { slotAt } from "./layout.ts";
import { CATS, SUITE_THEME } from "./look.ts";

type Pen = CanvasRenderingContext2D;

export interface SuiteView {
  look: Look;
  hour: number;
  christmas: boolean;
  slots: Slot[];
  /** Cards that wait for the owner, everywhere together. */
  waiting: number;
  /** Writing a card. */
  busy: boolean;
  /** How far the lift's doors are open, from 0 to 2. */
  lift: number;
  /** What the pointer is on. */
  hover: string | null;
  still: boolean;
}

/** A cat in its own coat, with its head where it looks. */
export function catPicture(index: number, { doing, walked }: Pick<Cat, "doing" | "walked">, beat: number): [art: "cat_walk" | "cat_sit" | "cat_sleep", drawing: Picture] {
  const art = `cat_${doing}` as const;
  return [art, picture(art, doing === "walk" ? Math.floor(walked / 2) : beat % 4, coatOf("cat", CATS[index]!.coat))];
}

/** Puts a drawing down with the middle of its feet at `x`, `y`, the other way round if it has to be. */
export function flipped(pen: Pen, flip: boolean, x: number, width: number, draw: (x: number) => void) {
  const left = Math.round(x - width / 2);
  if (!flip) return draw(left);
  pen.save();
  pen.translate(left * 2 + width, 0);
  pen.scale(-1, 1);
  draw(left);
  pen.restore();
}

export class SuitePainter extends Scene {
  private view: Outside | null = null;
  private viewKey = "";
  private room: Picture | null = null;
  private roomKey: unknown[] = [];
  private slots: Picture | null = null;
  private slotsKey = "";
  private festive: ReturnType<typeof wallDecorations> | null = null;

  paint(pen: Pen, layout: SuiteLayout, cats: Cats, view: SuiteView, now: number) {
    const { w, h, floor } = layout;
    const { christmas } = view;
    const time = view.still ? 0 : now;
    const hour = Math.round(view.hour * 6) / 6;
    const night = nightAt(hour);
    const key = `${w} ${floor} ${hour} ${christmas}`;
    if (key !== this.viewKey) [this.view, this.viewKey] = [outside(w, floor, hour, "city", christmas), key];
    if (this.roomKey[0] !== layout || this.roomKey[1] !== christmas) {
      const style = styleOf(SUITE_THEME);
      this.room = drawRoom(layout, style, true, christmas);
      const ink = this.room.getContext("2d")!;
      for (const { x, y, w, h } of layout.rugs) for (const [dx, dy] of [[10, h - 24], [w - 28, h - 24], [10, 8], [w - 28, 8]] as const) paw(ink, x + dx, y + dy, "#f2a6bb", 2);
      this.festive = christmas ? wallDecorations({ w, floor, board: layout.slots, clock: layout.clock }, style.accent, CATS.map(({ coat }) => coat)) : null;
      this.roomKey = [layout, christmas];
    }
    const slotsKey = JSON.stringify([layout.slots, layout.shown, view.slots]);
    if (slotsKey !== this.slotsKey) [this.slots, this.slotsKey] = [drawSlots(layout, view.slots), slotsKey];

    pen.drawImage(this.view!.sky, 0, 0);
    drawClouds(pen, w, this.view!.cloud, time);
    // So high up that the city is far below.
    pen.drawImage(this.view!.city, 0, -8);
    if (christmas) drawSnow(pen, w, floor, time);
    this.indoors(pen, w, h, night * 0.62, true, (room) => {
      room.drawImage(this.room!, 0, 0);
      if (this.festive) room.drawImage(this.festive.still, 0, 0);
      if (night < 0.6) daylight(room, layout, night, hour);
      return this.things(room, layout, cats, view, time, now);
    });
    if (this.festive) pen.drawImage(this.festive.lights[Math.floor(time / TWINKLE_MS) % TWINKLES]!, 0, 0);
    this.signs(pen, layout, cats, view, now);
  }

  private things(pen: Pen, layout: SuiteLayout, cats: Cats, view: SuiteView, time: number, now: number): Light[] {
    const { floor, desk, owner, pipe } = layout;
    const style = styleOf(SUITE_THEME);
    const lights: Light[] = [];
    const items: { z: number; draw(): void }[] = [];
    const add = (z: number, draw: () => void) => void items.push({ z, draw });
    const beat = (ms: number) => Math.floor(time / ms);
    const stamp = (drawing: Picture, x: number, y: number, id?: string) => {
      if (id && id === view.hover) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]] as const) pen.drawImage(bright(drawing), x + dx, y + dy);
      pen.drawImage(drawing, x, y);
    };

    // On the wall.
    stamp(picture("door", Math.round(view.lift)), layout.lift.x, layout.lift.y, "lift");
    if (view.christmas && view.lift < 0.5) {
      const wreath = drawn(decoration("wreath"));
      pen.drawImage(wreath, layout.lift.x + 32 - Math.round(wreath.width / 2), layout.lift.y + 17);
    }
    stamp(clock(view.hour, beat(500)), layout.clock.x, layout.clock.y);
    stamp(this.slots!, layout.slots.x, layout.slots.y, "send");
    const over = view.hover?.startsWith("slot-") ? Number(view.hover.slice(5)) : -1;
    if (over >= 0) outline(pen, slotAt(layout, over));
    const fall = (now - cats.sentAt) / FALL_MS;
    drawPipe(pen, pipe.x, pipe.h, fall >= 0 && fall < 1 ? fall ** 2 : null, view.hover === "send");
    lights.push({ x: layout.slots.x + layout.slots.w / 2, y: layout.slots.y + 30, r: 15, colour: "#ffb54a" }, { x: pipe.x + 7, y: floor - 6, r: 18, colour: "#9fe0f0" });

    for (const { art, x, y, w, h, z } of layout.things) {
      const drawing = own(art);
      if (art === "portrait") {
        stamp(drawing!, x, y, "portrait");
        lights.push({ x: x + w / 2, y: y + h / 2, r: 20, colour: "#ffcf7a" });
        continue;
      }
      if (art === "desk") {
        add(z, () => {
          shadow(pen, x + w / 2, z, w - 6);
          stamp(drawing!, x, y, "desk");
          stamp(deskTop(view.waiting), x, y - 23, "tray");
        });
        lights.push({ x: x + w / 2, y, r: 46, colour: "#ffb54a" });
        continue;
      }
      add(z, () => {
        if (art !== "chair") shadow(pen, x + w / 2, z, w - 2);
        if (drawing) return stamp(drawing, x, y, art);
        if (art === "christmas" || art === "presents") {
          const thing = decoration(art === "christmas" ? "tree" : art);
          return stamp(drawn(thing, beat(TWINKLE_MS)), x, z - thing.h);
        }
        const frames = framesOf(art as "fish_tank");
        stamp(picture(art as "fish_tank", frames > 1 ? beat(300) % frames : 0, paintFor(art, style)), x, y, art);
      });
      if (art === "christmas") lights.push({ x: x + 20, y: y + 34, r: 34, colour: "#ffcf7a" });
      if (art === "floor_lamp") lights.push({ x: x + 8, y: y + 10, r: 40, colour: "#ffb54a" });
      if (art === "fish_tank") lights.push({ x: x + 28, y: y + 18, r: 32, colour: "#62b8d8" });
    }

    add(desk.y + 9, () => {
      const typing = view.busy && !view.still;
      const figure = figureOf(view.look, typing ? "typing" : "seated", typing ? Math.floor(now / 140) : 0);
      stamp(figure.picture, Math.round(owner.x - figure.x), Math.round(owner.y - figure.y), "owner");
    });
    cats.cats.forEach((cat, i) => add(cat.z, () => this.cat(pen, cat, i, view, beat(cat.doing === "sleep" ? 750 : 500), stamp)));
    items.sort((a, b) => a.z - b.z).forEach(({ draw }) => draw());
    return lights;
  }

  private cat(pen: Pen, cat: Cat, i: number, view: SuiteView, beat: number, stamp: (drawing: Picture, x: number, y: number, id?: string) => void) {
    const [art, drawing] = catPicture(i, cat, beat + i);
    const { x } = cat.at;
    const y = Math.round(cat.at.y) - drawing.height;
    if (cat.z === cat.at.y) shadow(pen, x, cat.at.y, 18);
    // It's drawn walking to the right, and sitting and sleeping to the left.
    flipped(pen, cat.doing === "walk" ? cat.west : !cat.west, x, drawing.width, (left) => {
      stamp(drawing, left, y, `cat-${i}`);
      if (cat.carrying) {
        pen.fillStyle = "#16121a";
        pen.fillRect(left + 23, y + 13, 11, 9);
        pen.fillStyle = "#ffd6e2";
        pen.fillRect(left + 24, y + 14, 9, 7);
        pen.fillStyle = "#c2557c";
        pen.fillRect(left + 26, y + 16, 5, 1);
        pen.fillRect(left + 26, y + 18, 4, 1);
      }
      if (!view.christmas) return;
      const { hat, x: dx, y: dy } = petHat(art, drawing, 1);
      pen.drawImage(hat, left + dx, y + dy);
    });
  }

  /** What the dark doesn't dim. */
  private signs(pen: Pen, { papers }: SuiteLayout, cats: Cats, view: SuiteView, now: number) {
    if (view.waiting) question(pen, papers.x + papers.w / 2, papers.y - 24 + Math.round(view.still ? 0 : Math.sin(now / 350) * 2));
    for (const { at, happy, doing } of cats.cats) {
      const left = happy - now;
      if (left > 0)
        for (let i = 0; i < 3; i++) {
          const t = ((2500 - left) / 1400 + i / 3) % 1;
          pen.globalAlpha = 1 - t;
          glyph(pen, HEART, Math.round(at.x - 10 + i * 8), Math.round(at.y - (doing === "sleep" ? 18 : 24) - t * 16), "#ff6f91");
          pen.globalAlpha = 1;
        }
    }
  }
}

function outline(pen: Pen, { x, y, w, h }: Box) {
  pen.strokeStyle = "#fff6c9";
  pen.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
}
