// The basement as seen from the street: the earth under the pavement, with the server room cut
// open in it. It glows, and its light says how the Mac is doing.
import { pendingOrders, techOf, type BasementState } from "../lib/basement.ts";
import { blank, person as figureOf, picture, type Picture } from "../office/art/art.ts";
import { dressed } from "../office/christmas.ts";
import { shade } from "../office/colour.ts";
import type { Box } from "../office/layout.ts";
import { question } from "../office/paint.ts";
import { LED, LINE, TECH_LOOK } from "./art.ts";

/** How deep it goes under the pavement. */
export const DEPTH = 70;

/** The room, under the whole building. */
export const cellarRoom = ({ x, w }: Pick<Box, "x" | "w">, top: number): Box => ({ x: x + 8, y: top + 10, w: w - 16, h: DEPTH - 18 });

/** What the cut-away shows. Without a state nobody has heard from the basement yet, so it's dark. */
export interface CellarView {
  state: BasementState | null;
  christmas: boolean;
  hover: boolean;
}

export class CellarPainter {
  private band: Picture | null = null;

  /** Draws it at the bottom of the street, `top` down. */
  paint(out: CanvasRenderingContext2D, w: number, top: number, building: Box, { state, christmas, hover }: CellarView, now: number) {
    this.band = drawCellar(this.band, w, building, state, christmas, now);
    out.drawImage(this.band, 0, top);
    const { x, y, w: width, h } = cellarRoom(building, top);
    if (!hover) return;
    out.fillStyle = "#ffe7a026";
    out.fillRect(x, y, width, h);
    out.strokeStyle = "#fff6c9";
    out.strokeRect(x + 0.5, y + 0.5, width - 1, h - 1);
  }
}

function drawCellar(old: Picture | null, w: number, building: Box, state: BasementState | null, christmas: boolean, now: number): Picture {
  const [canvas, pen] = old && old.width === w && old.height === DEPTH ? [old, old.getContext("2d")!] : blank(w, DEPTH);
  pen.clearRect(0, 0, w, DEPTH);
  // Layers of earth, with stones and a pipe.
  const layers = [["#5a4232", 0], ["#4a3628", 16], ["#3d2c22", 38], ["#33251d", 56]] as const;
  for (const [colour, y] of layers) {
    pen.fillStyle = colour;
    pen.fillRect(0, y, w, DEPTH - y);
  }
  for (let i = 0; i < w / 7; i++) {
    const x = (i * 53) % w, y = 4 + ((i * 29) % (DEPTH - 8));
    pen.fillStyle = shade("#5a4232", (i % 3) - 1);
    pen.fillRect(x, y, 3, 2);
  }
  pen.fillStyle = LINE;
  pen.fillRect(0, 0, w, 2);
  pen.fillStyle = "#6f7480";
  pen.fillRect(0, 26, w, 4);
  pen.fillStyle = "#8f95a2";
  pen.fillRect(0, 26, w, 1);

  // The room, cut open.
  const room = cellarRoom(building, 0);
  pen.fillStyle = LINE;
  pen.fillRect(room.x - 3, room.y - 3, room.w + 6, room.h + 6);
  pen.fillStyle = "#7d7f86";
  pen.fillRect(room.x - 2, room.y - 2, room.w + 4, room.h + 4);
  pen.fillStyle = "#3b4152";
  pen.fillRect(room.x, room.y, room.w, room.h);
  pen.fillStyle = "#9ea5ae";
  pen.fillRect(room.x, room.y + room.h - 10, room.w, 10);
  pen.fillStyle = "#00000040";
  pen.fillRect(room.x, room.y + room.h - 10, room.w, 2);
  // Bricks, and the tiled floor.
  const floorY = room.y + room.h - 10;
  pen.fillStyle = shade("#3b4152", -1);
  for (let y = room.y + 6; y < floorY; y += 5) {
    pen.fillRect(room.x, y, room.w, 1);
    for (let x = room.x + ((y / 5) % 2 ? 0 : 5); x < room.x + room.w; x += 10) pen.fillRect(x, y - 4, 1, 4);
  }
  for (let x = room.x; x < room.x + room.w; x += 8) {
    pen.fillStyle = (x / 8) % 2 ? "#9ea5ae" : "#949ba5";
    pen.fillRect(x, floorY, Math.min(8, room.x + room.w - x), 10);
  }
  pen.fillStyle = "#00000040";
  pen.fillRect(room.x, floorY, room.w, 2);
  // The tube under the ceiling, with what comes in and goes out sliding along it.
  pen.fillStyle = LINE;
  pen.fillRect(room.x, room.y + 1, room.w, 5);
  pen.fillStyle = "#56627a";
  pen.fillRect(room.x, room.y + 2, room.w, 3);
  pen.fillStyle = "#7d8aa6";
  pen.fillRect(room.x, room.y + 2, room.w, 1);
  for (let i = 0; i < (state ? 6 : 0); i++) {
    const out = i % 3 === 2;
    const span = room.w + 8;
    const travel = ((now / 40 + i * (span / 6)) % span);
    const x = out ? room.x + room.w - travel : room.x - 4 + travel;
    if (x < room.x || x > room.x + room.w - 4) continue;
    pen.fillStyle = out ? "#ff9a4a" : LED.green;
    pen.fillRect(Math.round(x), room.y + 3, 4, 2);
  }
  const metrics = state?.metrics;
  // Racks, as many as fit in half the room, never more than four, blinking faster when busier.
  const racks = Math.max(2, Math.min(4, Math.floor((room.w / 2 - 6) / 13)));
  const rackTop = room.y + 10;
  for (let i = 0; i < racks; i++) {
    const x = room.x + 5 + i * 13;
    pen.fillStyle = LINE;
    pen.fillRect(x, rackTop, 12, floorY - rackTop + 2);
    pen.fillStyle = "#2f333e";
    pen.fillRect(x + 1, rackTop + 1, 10, floorY - rackTop);
    pen.fillStyle = "#454b59";
    pen.fillRect(x + 1, rackTop + 1, 10, 1);
    for (let j = 0; j < 6; j++) {
      const y = rackTop + 4 + j * 5;
      pen.fillStyle = "#1f2229";
      pen.fillRect(x + 2, y, 8, 3);
      const on = state !== null && (now / (900 - (metrics?.cpu ?? 0) * 700) + i * 0.37 + j * 0.21) % 1 < 0.5;
      pen.fillStyle = on ? (christmas && (i + j) % 2 ? LED.red : LED.green) : LED.off;
      pen.fillRect(x + 8, y + 1, 1, 1);
    }
  }
  // The water tank: how full it is, is how much memory is used.
  const tank = { x: room.x + 9 + racks * 13, y: floorY - 22, w: 14, h: 20 };
  pen.fillStyle = LINE;
  pen.fillRect(tank.x - 1, tank.y - 1, tank.w + 2, tank.h + 3);
  pen.fillStyle = "#c9d4e2";
  pen.fillRect(tank.x, tank.y, tank.w, tank.h);
  const used = metrics ? metrics.memory.used / metrics.memory.total : 0;
  const water = Math.round((tank.h - 2) * used);
  const pressure = metrics?.memory.pressure;
  pen.fillStyle = pressure === "critical" ? "#e05a4a" : pressure === "warn" ? "#e8a83a" : "#4a90d8";
  pen.fillRect(tank.x + 1, tank.y + tank.h - 1 - water, tank.w - 2, water);
  pen.fillStyle = "#ffffff55";
  pen.fillRect(tank.x + 2, tank.y + tank.h - 1 - water, tank.w - 4, 1);
  pen.fillStyle = "#8f9aac";
  pen.fillRect(tank.x - 1, tank.y + tank.h + 2, 2, 2);
  pen.fillRect(tank.x + tank.w - 1, tank.y + tank.h + 2, 2, 2);
  // The tech at his desk, typing while he works, with his screen lighting him.
  const desk = { x: Math.max(tank.x + tank.w + 30, room.x + room.w - 46), y: floorY - 21 };
  const look = christmas ? dressed(TECH_LOOK, "pm") : TECH_LOOK;
  const tech = state && techOf(state).state;
  const works = tech === "acting" || tech === "thinking";
  const figure = figureOf(look, works ? "typing" : "seated", works ? Math.floor(now / 140) : 0);
  pen.save();
  pen.beginPath();
  pen.rect(room.x, room.y, room.w, room.h);
  pen.clip();
  pen.drawImage(figure.picture, Math.round(desk.x - figure.x), Math.round(floorY + 7 - figure.y));
  pen.drawImage(picture("desk"), desk.x - 28, desk.y);
  pen.drawImage(picture("desk_front"), desk.x - 28, desk.y);
  pen.restore();
  const glow = pen.createRadialGradient(desk.x, desk.y - 6, 1, desk.x, desk.y - 6, 24);
  glow.addColorStop(0, works ? "#62f28f55" : "#62f28f2a");
  glow.addColorStop(1, "#62f28f00");
  pen.globalCompositeOperation = "screen";
  pen.fillStyle = glow;
  pen.fillRect(desk.x - 24, room.y, 48, room.h);
  pen.globalCompositeOperation = "source-over";
  if (!state) {
    // Nobody has answered yet: the lights are off.
    pen.fillStyle = "#0e0f1aa0";
    pen.fillRect(room.x, room.y, room.w, room.h);
  }
  // The light by the door: its colour is how the Mac is doing.
  const colour = !state ? "#5a6070" : state.paused ? LED.red : { good: LED.green, warn: LED.amber, bad: LED.red }[state.health];
  const bx = room.x + room.w - 9, by = room.y + 10;
  pen.fillStyle = LINE;
  pen.fillRect(bx - 1, by - 1, 6, 6);
  pen.fillStyle = colour;
  pen.fillRect(bx, by, 4, 4);
  pen.fillStyle = "#ffffff99";
  pen.fillRect(bx, by, 1, 1);
  const light = pen.createRadialGradient(bx + 2, by + 2, 1, bx + 2, by + 2, 30);
  light.addColorStop(0, `${colour}66`);
  light.addColorStop(1, `${colour}00`);
  pen.globalCompositeOperation = "screen";
  pen.fillStyle = light;
  pen.fillRect(room.x, room.y, room.w, room.h);
  pen.globalCompositeOperation = "source-over";
  // Something waits for the owner.
  if (state && pendingOrders(state).length > 0) question(pen, desk.x, room.y + 5 + Math.round(Math.sin(now / 350)));
  // A grate in the pavement over it, glowing too.
  const grate = { x: building.x + building.w - 40, w: 26 };
  pen.fillStyle = LINE;
  pen.fillRect(grate.x - 1, 0, grate.w + 2, 4);
  for (let i = 0; i < grate.w; i += 3) {
    pen.fillStyle = colour;
    pen.fillRect(grate.x + i, 1, 2, 2);
  }
  return canvas;
}
