// Draws the office, one whole picture at a time, at the size of the art. The page
// shows it enlarged. What doesn't move is drawn once and kept.
import type { OfficeTheme } from "../../shared/theme.ts";
import type { ActivityState, Role } from "../../shared/types.ts";
import { blank, drawn, framesOf, person as figureOf, picture, type Look, type Picture } from "./art/art.ts";
import { flipchart } from "./art/coach.ts";
import { closet } from "./art/janitor.ts";
import { furniture as forMuse } from "./art/muse.ts";
import { decoration, deskLights, dressed, isDecoration, petHat, snowOn, TWINKLE_MS, TWINKLES, wallDecorations } from "./christmas.ts";
import { mix, shade } from "./colour.ts";
import type { Box, Layout, Spot } from "./layout.ts";
import { coatOf, paintFor, petsOf, styleOf, type Style } from "./looks.ts";
import type { Placed } from "./place.ts";
import { cut } from "./props.ts";
import { drawClouds, drawSnow, nightAt, outside, chance, type Outside } from "./sky.ts";
import { drawFloor, drawRug, drawWall } from "./surfaces.ts";
import { isWorking, type Person, type World } from "./world.ts";

type Pen = CanvasRenderingContext2D;
const furniture = { ...forMuse, closet, flipchart };
/** Whose furniture looks different once they work here. */
const OWNERS: Record<string, Role> = { closet: "janitor", flipchart: "coach" };

/** What the room shows besides the people in it. */
export interface RoomView {
  looks: Record<string, Look>;
  /** 0 to 24. */
  hour: number;
  /** Null: an ordinary office. */
  theme: OfficeTheme | null;
  /** Decorated for Christmas. */
  christmas: boolean;
  /** Off while the company is paused. */
  lights: boolean;
  /** The colours of the cards in each column of the task board. */
  notes: string[][];
  /** The colours of the open ideas. Null: there's no ideas board. */
  ideas: string[] | null;
  /** Papers that wait on the owner's desk. */
  papers: number;
  /** How much paper each person has used today, from 0 to 3. */
  paperwork: Partial<Record<Role, number>>;
  /** How far the lift's doors are open, from 0 to 2. */
  lift: number;
  /** What the pointer is on. */
  hover: string | null;
  still: boolean;
}

export const SCREEN: Partial<Record<ActivityState, string>> = {
  thinking: "#9a86ff", reading: "#3fd0d8", typing: "#4a9eff", running: "#ff9a3c", talking: "#5fcf72",
};
const LAMP = "#ffb54a";
const DARK = "#14141f";
/** How long one picture of a theme's drawing stays. */
const PROP_MS = 620;

const outlines = new WeakMap<Picture, Picture>();
/** The drawing as a bright shape, to show around what can be clicked. */
function bright(drawing: Picture): Picture {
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

function shadow(pen: Pen, middle: number, base: number, w: number) {
  pen.fillStyle = "#00000038";
  pen.fillRect(Math.round(middle - w / 2), Math.round(base) - 2, w, 3);
  pen.fillRect(Math.round(middle - w / 2) + 2, Math.round(base) + 1, w - 4, 1);
}

const MARK = ["..###..", ".#####.", "##...##", "....##.", "...##..", "...##..", ".......", "...##..", "...##.."];
const Z = ["#####", "...#.", "..#..", ".#...", "#####"];
function glyph(pen: Pen, rows: string[], x: number, y: number, colour: string, line?: string) {
  const dots = (dx: number, dy: number) => rows.forEach((row, j) => [...row].forEach((c, i) => c === "#" && pen.fillRect(x + i + dx, y + j + dy, 1, 1)));
  if (line) {
    pen.fillStyle = line;
    for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1]] as const) dots(dx, dy);
  }
  pen.fillStyle = colour;
  dots(0, 0);
}
export const question = (pen: Pen, x: number, y: number) => glyph(pen, MARK, Math.round(x) - 3, Math.round(y), "#ffd65c", "#16121a");

/** The open ideas as notes on their board, as many as it has room for. */
function pinIdeas(pen: Pen, x: number, y: number, ideas: string[]) {
  ideas.slice(0, 9).forEach((colour, i) => {
    const [left, top] = [x + 3 + (i % 3) * 8, y + 11 + Math.floor(i / 3) * 8];
    pen.fillStyle = "#00000050";
    pen.fillRect(left + 1, top + 1, 6, 6);
    pen.fillStyle = colour;
    pen.fillRect(left, top, 6, 6);
    pen.fillStyle = shade(colour, -3);
    pen.fillRect(left + 1, top + 2, 4, 1);
    pen.fillRect(left + 1, top + 4, 3, 1);
  });
}

/** Seen from behind its screen. */
export function laptop(pen: Pen, x: number, y: number, colour: string) {
  for (const [dx, dy, w, h, fill] of [[-9, -13, 18, 12, DARK], [-8, -12, 16, 10, "#c3c9d6"], [-8, -12, 16, 1, "#eef1f7"], [-1, -8, 2, 2, colour]] as const) {
    pen.fillStyle = fill;
    pen.fillRect(x + dx, y + dy, w, h);
  }
}

/** How far the broom is to the side, as the Janitor sweeps. */
const SWEEP = [0, -5, -10, -5];
/** Stands at `x`, `y`, next to whoever holds it. */
export function broom(pen: Pen, x: number, y: number, moment = 0) {
  const aside = SWEEP[moment % SWEEP.length]!;
  const stick = (from: number, w: number, colour: string) => {
    pen.fillStyle = colour;
    for (let i = 0; i < 28; i++) pen.fillRect(x + from + Math.round((aside * i) / 28), y - 35 + i, w, 1);
  };
  stick(-2, 4, DARK);
  stick(-1, 2, "#c99660");
  stick(-1, 1, "#e3b982");
  for (const [dx, dy, w, h, fill] of [
    [-1, -36, 2, 1, DARK], [-4, -8, 8, 8, DARK], [-5, -5, 10, 5, DARK], [-3, -7, 6, 2, "#b5402f"], [-3, -5, 6, 4, "#e0b04a"], [-4, -3, 8, 2, "#e0b04a"], [-2, -4, 1, 3, "#a8782c"], [1, -4, 1, 3, "#a8782c"],
  ] as const) {
    pen.fillStyle = fill;
    pen.fillRect(x + (dy === -36 ? 0 : aside) + dx, y + dy, w, h);
  }
  // Dust, where it has just been.
  pen.fillStyle = "#e8dcc4b0";
  if (moment % SWEEP.length > 1) for (const [dx, dy] of [[-9, -2], [-11, -5], [-7, -6]] as const) pen.fillRect(x + aside + dx, y + dy, 2, 2);
}

// ---- What stays the same ---------------------------------------------------

/** Wall, floor and rugs. The windows are holes. */
function drawRoom({ w, h, floor, windows, rugs }: Layout, style: Style, themed: boolean, christmas: boolean): Picture {
  const [canvas, pen] = blank(w, h);
  const { wall, wallColour, wood } = style;
  drawWall(pen, { x: 0, y: 0, w, h: floor }, wall, wallColour, wood);
  pen.fillStyle = themed ? shade(wood, -1) : shade(wallColour, -2);
  pen.fillRect(0, 0, w, 4);
  if (themed) {
    pen.fillStyle = shade(wood, -4);
    pen.fillRect(0, 4, w, 1);
  }
  for (const { x, y, w: width, h: height } of windows) {
    pen.fillStyle = DARK;
    if (themed) {
      pen.fillRect(x - 4, y - 4, width + 8, height + 8);
      pen.fillStyle = wood;
      pen.fillRect(x - 3, y - 3, width + 6, height + 6);
      pen.fillStyle = shade(wood, 1.5);
      pen.fillRect(x - 3, y - 3, width + 6, 1);
      pen.fillRect(x - 3, y - 3, 1, height + 6);
      pen.fillStyle = DARK;
      pen.fillRect(x - 1, y - 1, width + 2, height + 2);
    } else pen.fillRect(x - 2, y - 2, width + 4, height + 4);
    pen.clearRect(x, y, width, height);
    if (themed) pen.fillStyle = shade(wood, -2);
    pen.fillRect(x + Math.floor(width / 2) - 1, y, 2, height);
    pen.fillRect(x, y + Math.round(height * 0.66), width, 2);
    if (christmas) {
      const half = Math.floor(width / 2) - 1;
      snowOn(pen, x, y + height, half, 6);
      snowOn(pen, x + half + 2, y + height, width - half - 2, 6);
      snowOn(pen, x, y + Math.round(height * 0.66), half, 2);
      snowOn(pen, x + half + 2, y + Math.round(height * 0.66), width - half - 2, 2);
    }
    pen.fillStyle = themed ? DARK : shade(wallColour, 3);
    pen.fillRect(x - 3 - (themed ? 3 : 0), y + height + 2, width + 6 + (themed ? 6 : 0), themed ? 5 : 2);
    if (!themed) continue;
    pen.fillStyle = shade(wood, 1);
    pen.fillRect(x - 5, y + height + 3, width + 10, 3);
    pen.fillStyle = shade(wood, 2.4);
    pen.fillRect(x - 5, y + height + 3, width + 10, 1);
  }
  const skirting = themed ? shade(wood, -1.5) : wallColour;
  pen.fillStyle = shade(skirting, themed ? -1 : -3);
  pen.fillRect(0, floor - 5, w, 5);
  pen.fillStyle = shade(skirting, 2);
  pen.fillRect(0, floor - 6, w, 1);

  drawFloor(pen, { x: 0, y: floor, w, h: h - floor }, style.floor, style.floorColour);
  pen.fillStyle = "#00000040";
  pen.fillRect(0, floor, w, 3);
  for (const rug of rugs) drawRug(pen, rug, style.rug, style.rugEdge);
  return canvas;
}

let glass: Box | null = null;
/** Where the screen is in the drawing of a desk seen from behind. */
function screenOf(): Box {
  if (glass) return glass;
  const marked = picture("desk_north", 0, { j: "#00ff01", J: "#00ff01" });
  const { data } = marked.getContext("2d")!.getImageData(0, 0, marked.width, marked.height);
  let [left, top, right, bottom] = [99, 99, 0, 0];
  for (let i = 0; i < data.length; i += 4) {
    if (data[i] !== 0 || data[i + 1] !== 255 || data[i + 2] !== 1) continue;
    const x = (i / 4) % marked.width, y = Math.floor(i / 4 / marked.width);
    [left, top, right, bottom] = [Math.min(left, x), Math.min(top, y), Math.max(right, x), Math.max(bottom, y)];
  }
  return (glass = { x: left, y: top, w: right - left + 1, h: bottom - top + 1 });
}

// ---- The picture -----------------------------------------------------------

interface Light {
  x: number;
  y: number;
  r: number;
  colour: string;
}

export class RoomPainter {
  private view: Outside | null = null;
  private viewKey = "";
  private room: Picture | null = null;
  private roomOf: Layout | null = null;
  private roomKey = "";
  private style = styleOf(null);
  private festive: { still: Picture; lights: Picture[] } | null = null;
  /** Drawn on again for every picture. */
  private sheets: [Picture, Pen][] = [];

  private sheet(i: number, w: number, h: number): [Picture, Pen] {
    const sheet = (this.sheets[i] ??= blank(w, h));
    if (sheet[0].width !== w || sheet[0].height !== h) Object.assign(sheet[0], { width: w, height: h });
    const [, pen] = sheet;
    pen.globalCompositeOperation = "source-over";
    pen.clearRect(0, 0, w, h);
    return sheet;
  }

  paint(pen: Pen, layout: Layout, world: World, view: RoomView, now: number) {
    const { w, h, floor } = layout;
    const hour = Math.round(view.hour * 6) / 6;
    const night = nightAt(hour);
    const { theme, christmas } = view;
    const style = (this.style = styleOf(theme));
    const key = `${w} ${floor} ${hour} ${style.outside} ${christmas}`;
    if (key !== this.viewKey) [this.view, this.viewKey] = [outside(w, floor, hour, style.outside, christmas), key];
    const roomKey = `${christmas} ${world.people.length} ${Object.values(style).slice(0, 9).join()}`;
    if (layout !== this.roomOf || roomKey !== this.roomKey) {
      [this.room, this.roomOf, this.roomKey] = [drawRoom(layout, style, theme !== null, christmas), layout, roomKey];
      this.festive = christmas ? wallDecorations(layout, style.accent, world.people.map(({ id }) => view.looks[id]?.paint.B ?? "#d8402f")) : null;
    }

    // Outside first. The room goes over it, with its windows open.
    const { sky, city, cloud } = this.view!;
    pen.drawImage(sky, 0, 0);
    if (style.outside !== "space") drawClouds(pen, w, cloud, view.still ? 0 : now);
    pen.drawImage(city, 0, -14);
    if (view.christmas) drawSnow(pen, w, floor, view.still ? 0 : now);

    const [inside, room] = this.sheet(0, w, h);
    room.drawImage(this.room!, 0, 0);
    if (this.festive) room.drawImage(this.festive.still, 0, 0);
    if (night < 0.6) this.daylight(room, layout, night, hour);
    const lights = this.things(room, layout, world, view, now);

    const dark = view.lights ? night * 0.65 : Math.max(0.75, night);
    const [shape, keep] = this.sheet(1, w, h);
    keep.drawImage(inside, 0, 0);
    if (dark > 0.02) {
      const [shades, shadePen] = this.sheet(2, w, h);
      shadePen.fillStyle = mix("#ffffff", view.lights ? "#5a5f9a" : "#3c4078", dark);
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
    if (this.festive && view.lights) pen.drawImage(this.festive.lights[view.still ? 1 : Math.floor(now / TWINKLE_MS) % TWINKLES]!, 0, 0);
    this.signs(pen, layout, world, view, now);
  }

  /** Sunlight on the floor, below each window. */
  private daylight(pen: Pen, { windows, floor }: Layout, night: number, hour: number) {
    pen.globalAlpha = 0.17 * (1 - night / 0.6);
    pen.fillStyle = hour > 15.5 ? "#ffb070" : "#fff3cf";
    for (const { x, w } of windows)
      for (let i = 0; i < 46; i++)
        for (const half of [0, w / 2]) pen.fillRect(Math.round(x + half + i * 0.5) + 3, floor + 4 + i, Math.round(w / 2) - 5, 1);
    pen.globalAlpha = 1;
  }

  /** Everything that stands in the room, furthest away first. Returns the lights that are on. */
  private things(pen: Pen, layout: Layout, world: World, view: RoomView, now: number): Light[] {
    const lights: Light[] = [];
    const items: { z: number; draw(): void }[] = [];
    const add = (z: number, draw: () => void) => void items.push({ z, draw });
    const stamp = (drawing: Picture, x: number, y: number, id?: string) => {
      [x, y] = [Math.round(x), Math.round(y)];
      if (id && id === view.hover) for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]] as const) pen.drawImage(bright(drawing), x + dx, y + dy);
      pen.drawImage(drawing, x, y);
    };
    const beat = (ms: number) => (view.still ? 0 : Math.floor(now / ms));
    const { style } = this;
    const propAt = (placed: Placed, x: number, y: number) => {
      const i = layout.props.indexOf(placed);
      stamp(drawn(cut(placed.prop), beat(PROP_MS + i * 37) % placed.prop.frames.length), x, y, `prop-${i}`);
    };

    // On the wall.
    stamp(picture("door", Math.round(view.lift)), layout.lift.x, layout.lift.y, "lift");
    if (view.christmas) this.wreath(pen, layout.lift, view.lift);
    this.board(pen, layout.board, view);
    const { lights: plate, clock } = layout;
    pen.fillStyle = view.hover === "lights" ? "#fff6c9" : DARK;
    pen.fillRect(plate.x - 1, plate.y - 1, plate.w + 2, plate.h + 2);
    pen.fillStyle = "#e8e2d0";
    pen.fillRect(plate.x, plate.y, plate.w, plate.h);
    pen.fillStyle = view.lights ? "#7fcf6a" : "#b04a3a";
    pen.fillRect(plate.x + 3, plate.y + (view.lights ? 3 : 6), 2, 3);
    stamp(picture("wall_clock"), clock.x, clock.y, "clock");
    const turn = (turns: number, length: number, colour: string) => {
      for (let i = 0; i <= length; i += 0.5) {
        pen.fillStyle = colour;
        pen.fillRect(Math.round(clock.x + 13.5 + Math.sin(turns * 2 * Math.PI) * i), Math.round(clock.y + 13.5 - Math.cos(turns * 2 * Math.PI) * i), 1, 1);
      }
    };
    turn((view.hour % 12) / 12, 5, "#141419");
    turn(view.hour % 1, 8, "#141419");

    for (const placed of layout.props) {
      const { prop, desk, x, y, z } = placed;
      if (desk) continue;
      if (prop.place === "wall") {
        propAt(placed, x, y);
        if (view.lights) lights.push({ x: x + placed.w / 2, y: y + placed.h / 2, r: 15, colour: LAMP });
        continue;
      }
      const { foot } = cut(prop);
      add(z, () => {
        shadow(pen, x + foot.x + foot.w / 2, z, Math.max(8, foot.w));
        propAt(placed, x, y);
      });
    }

    const isHere = (wanted: Role) => world.people.some(({ role }) => role === wanted);
    for (const { art, x, y, w, z, use } of layout.things) {
      if (use === "ideas" && !view.ideas) continue;
      const drawing = isDecoration(art) ? decoration(art) : art in furniture ? cut(furniture[art as keyof typeof furniture]) : null;
      if (drawing) {
        add(z, () => {
          shadow(pen, x + drawing.foot.x + drawing.foot.w / 2, z, Math.max(8, drawing.foot.w));
          stamp(drawn(drawing, art in OWNERS ? Number(isHere(OWNERS[art]!)) : beat(TWINKLE_MS)), x, y, use);
          if (use === "ideas") pinIdeas(pen, x, y, view.ideas!);
        });
        if (art === "tree" && view.lights) lights.push({ x: x + w / 2, y: y + 34, r: 30, colour: "#ffcf7a" });
        continue;
      }
      const frames = framesOf(art as never);
      add(z, () => {
        shadow(pen, x + w / 2, z, w);
        stamp(picture(art as never, frames > 1 ? beat(art === "water_cooler" ? 900 : 300) % frames : 0, paintFor(art, style)), x, y, use);
      });
    }

    const sitting = (role: string, seat: Spot) => world.people.find((person) => person.role === role && person.settled && person.spot === seat);
    const screen = (sitter: Person | undefined) => (sitter && isWorking(sitter.state) && SCREEN[sitter.state]) || null;
    for (const [role, desk] of Object.entries(layout.desks)) {
      const there = sitting(role, desk.seat);
      const colour = screen(there);
      const placed = layout.props.find((prop) => prop.desk === role);
      const paper = view.paperwork[role as Role] ?? 0;
      // It stands on the papers if there are any.
      const onDesk = placed && (() => propAt(placed, placed.x, paper ? desk.y + (desk.facing === "south" ? 1 : 8) - placed.h : placed.y));
      this.desk(desk, colour, paper, Boolean(there), { pen, add, lights, beat, stamp, view, onDesk });
    }
    // Muse has a laptop on their knees instead.
    const { at, z } = layout.beanbag.seat;
    const glow = screen(sitting("muse", layout.beanbag.seat));
    if (glow) {
      add(z + 1, () => laptop(pen, at.x, at.y, glow));
      lights.push({ x: at.x, y: at.y - 14, r: 26, colour: glow });
    }
    // The Janitor's broom waits where they left it.
    const { seat } = layout.closet;
    const janitor = sitting("janitor", seat);
    if (isHere("janitor")) add(seat.z + 1, () => broom(pen, seat.at.x + 11, seat.at.y, janitor?.state === "running" ? beat(220) : 0));
    // The owner's.
    const { owner } = layout;
    this.desk({ ...owner, facing: "north" }, "#58b88a", 0, view.lights, { pen, add, lights, beat, stamp, view }, "computer");
    add(owner.y + 45, () => {
      const { tray } = owner;
      shadow(pen, tray.x + tray.w / 2, tray.y + tray.h, tray.w - 6);
      stamp(picture("side_table", 0, style.woodPaint), tray.x + 3, tray.y + tray.h - 16, "papers");
      for (let i = 0; i < Math.min(view.papers * 2, 9); i++) {
        const [x, y] = [tray.x + 9 + ((i * 5) % 3), tray.y + tray.h - 17 - i * 3];
        pen.fillStyle = view.hover === "papers" ? "#fff6c9" : "#16121a";
        pen.fillRect(x - 1, y - 1, 18, 6);
        pen.fillStyle = i % 2 ? "#f5f1e2" : "#e4dcc4";
        pen.fillRect(x, y, 16, 4);
        pen.fillStyle = i % 2 ? "#c9c0a6" : "#d9402a";
        pen.fillRect(x + (i % 2 ? 2 : 12), y + 1, i % 2 ? 9 : 2, 1);
      }
    });

    for (const person of world.people) add(person.z, () => this.person(pen, person, world, view, stamp));
    world.pets.forEach((pet, i) =>
      add(pet.at.y, () => {
        const art = `${pet.kind}_${pet.doing}` as "cat_walk";
        const coat = petsOf(view.theme)[i]?.coat ?? null;
        const drawing = picture(art, pet.doing === "walk" ? Math.floor(pet.walked / 2) : beat(pet.doing === "sleep" ? 750 : 500) % 4, coatOf(pet.kind, coat));
        const [x, y] = [Math.round(pet.at.x - drawing.width / 2), Math.round(pet.at.y - drawing.height)];
        shadow(pen, pet.at.x, pet.at.y, 18);
        if (pet.west) {
          pen.save();
          pen.translate(x * 2 + drawing.width, 0);
          pen.scale(-1, 1);
        }
        stamp(drawing, x, y, `pet-${i}`);
        if (view.christmas) {
          const { hat, x: dx, y: dy } = petHat(art, drawing, i);
          pen.drawImage(hat, x + dx, y + dy);
        }
        if (pet.west) pen.restore();
      }),
    );
    items.sort((a, b) => a.z - b.z).forEach(({ draw }) => draw());
    return lights;
  }

  private desk(
    { x, y, facing }: { x: number; y: number; facing: "south" | "north" }, colour: string | null, paperwork: number, lamp: boolean,
    { pen, add, lights, beat, stamp, view, onDesk }: {
      pen: Pen; add(z: number, draw: () => void): void; lights: Light[]; beat(ms: number): number; stamp(drawing: Picture, x: number, y: number, id?: string): void;
      view: RoomView; onDesk?: () => void;
    },
    id?: string,
  ) {
    const south = facing === "south";
    const bottom = y + (south ? 36 : 44);
    add(south ? bottom : bottom - 2, () => {
      shadow(pen, x + 28, bottom, 56);
      const { woodPaint, accent } = this.style;
      const art = south ? "desk" : "desk_north";
      stamp(picture(art, 0, !south && colour ? { ...woodPaint, j: shade(colour, -6), J: shade(colour, -6) } : woodPaint), x, y, id);
      if (view.christmas) pen.drawImage(deskLights(accent, beat(TWINKLE_MS) % TWINKLES, view.lights), x, y + (south ? 24 : 33));
      if (paperwork) pen.drawImage(picture("token_tower", paperwork - 1), south ? x + 42 : x - 2, south ? y - 3 : y + 4);
      if (south) {
        pen.drawImage(picture("desk_cup"), x + 2, y + 8);
        pen.drawImage(picture("desk_front"), x, y);
      } else {
        pen.drawImage(picture("desk_cup"), x + 42, y + 24);
        if (colour) {
          // Lines of work that scroll by.
          const screen = screenOf();
          const first = beat(260);
          for (let row = 0; row * 2 < screen.h - 3; row++) {
            const random = chance((first + row) * 7919 + x * 31 + 17);
            random();
            const indent = Math.floor(random() * 4) * 2;
            pen.fillStyle = shade(colour, random() < 0.3 ? 7 : 3);
            pen.fillRect(x + screen.x + 2 + indent, y + screen.y + 2 + row * 2, Math.max(2, Math.floor(random() * (screen.w - indent - 5))), 1);
          }
        }
      }
      onDesk?.();
    });
    if (!south) add(bottom + 14, () => stamp(picture("desk_chair"), x + 12, bottom - 3));
    if (lamp) lights.push({ x: south ? x + 9 : x + 47, y: y + (south ? 12 : 16), r: 28, colour: LAMP });
    if (colour) lights.push({ x: x + 28, y: y + (south ? -2 : 8), r: 30, colour });
  }

  private person(pen: Pen, person: Person, world: World, view: RoomView, stamp: (drawing: Picture, x: number, y: number, id?: string) => void) {
    const at = person.settled ? person.spot.at : person.at;
    const look = view.looks[person.id]!;
    const figure = figureOf(view.christmas ? dressed(look, person.role) : look, person.pose, world.frameOf(person));
    const onFeet = /walking|standing|holding/.test(person.pose);
    if (onFeet) shadow(pen, at.x, at.y, 20);
    stamp(figure.picture, at.x - figure.x, at.y - figure.y, person.id);
    if ((person.carrying || person.asking) && onFeet && person.pose !== "walking_back") {
      const [x, y] = [Math.round(at.x) - 7, Math.round(at.y) - 24];
      pen.fillStyle = "#16121a";
      pen.fillRect(x - 1, y - 1, 14, 12);
      pen.fillStyle = "#f5f1e2";
      pen.fillRect(x, y, 12, 10);
      pen.fillStyle = "#a9a28c";
      for (const line of [2, 4, 6]) pen.fillRect(x + 2, y + line, 8, 1);
    }
  }

  /** On the lift. Each half goes with its door. */
  private wreath(pen: Pen, lift: Box, open: number) {
    const drawing = drawn(decoration("wreath"));
    const half = drawing.width / 2;
    const [x, y] = [lift.x + 32 - half, lift.y + 17];
    const away = Math.round(open) * 11;
    pen.save();
    pen.beginPath();
    pen.rect(lift.x + 4, lift.y, 56, lift.h);
    pen.clip();
    for (const side of [0, 1]) pen.drawImage(drawing, side * half, 0, half, drawing.height, x + side * half + (side ? away : -away), y, half, drawing.height);
    pen.restore();
  }

  /** The cards on the wall, as small as they are from here. */
  private board(pen: Pen, { x, y, w, h }: Box, view: RoomView) {
    if (view.hover === "board") {
      pen.fillStyle = "#fff6c9";
      pen.fillRect(x - 5, y - 5, w + 10, h + 10);
    }
    pen.fillStyle = "#1a1414";
    pen.fillRect(x - 4, y - 4, w + 8, h + 8);
    pen.fillStyle = "#8b5a2b";
    pen.fillRect(x - 3, y - 3, w + 6, h + 6);
    pen.fillStyle = "#c99a66";
    pen.fillRect(x, y, w, h);
    const random = chance(3);
    pen.fillStyle = "#a87c4d";
    for (let i = 0; i < w * h * 0.07; i++) pen.fillRect(x + Math.floor(random() * w), y + Math.floor(random() * h), 1, 1);
    const width = w / view.notes.length;
    const size = Math.floor(width) - 5;
    view.notes.forEach((column, i) => {
      const left = Math.round(x + i * width);
      if (i) {
        pen.fillStyle = "#8f6238";
        pen.fillRect(left, y, 1, h);
      }
      pen.fillStyle = "#f4ead0";
      pen.fillRect(left + 3, y + 3, size, 3);
      column.slice(0, Math.floor((h - 10) / 10)).forEach((colour, j) => {
        const top = y + 9 + j * 10;
        pen.fillStyle = "#00000050";
        pen.fillRect(left + 4, top + 1, size, 8);
        pen.fillStyle = colour;
        pen.fillRect(left + 3, top, size, 8);
        pen.fillStyle = shade(colour, -3);
        pen.fillRect(left + 5, top + 2, size - 4, 1);
        pen.fillRect(left + 5, top + 4, size - 6, 1);
      });
    });
  }

  /** Small signs over people's heads, which the dark doesn't dim. */
  private signs(pen: Pen, _: Layout, world: World, view: RoomView, now: number) {
    const beat = view.still ? 0 : now;
    for (const person of world.people) {
      const at = person.settled ? person.spot.at : person.at;
      if (person.asking && person.settled) question(pen, at.x, at.y - 68 + Math.round(Math.sin(beat / 350) * 2));
      if (person.pose === "seated_sleeping")
        for (let i = 0; i < 3; i++) {
          const t = (beat / 2600 + i / 3) % 1;
          pen.globalAlpha = 1 - t;
          glyph(pen, Z, Math.round(at.x + 10 + t * 10), Math.round(at.y - 34 - t * 18), "#dfe6ff");
          pen.globalAlpha = 1;
        }
    }
    for (const pet of world.pets) {
      const left = pet.happy - now;
      if (left <= 0) continue;
      for (let i = 0; i < 3; i++) {
        const t = ((2500 - left) / 1400 + i / 3) % 1;
        pen.globalAlpha = 1 - t;
        glyph(pen, [".#.#.", "#####", "#####", ".###.", "..#.."], Math.round(pet.at.x - 10 + i * 8), Math.round(pet.at.y - 24 - t * 16), "#ff6f91");
        pen.globalAlpha = 1;
      }
    }
  }
}

function glow(pen: Pen, { x, y, r, colour }: Light, strength: string) {
  const light = pen.createRadialGradient(x, y, 1, x, y, r);
  light.addColorStop(0, colour + strength);
  light.addColorStop(1, `${colour}00`);
  pen.fillStyle = light;
  pen.fillRect(x - r, y - r, r * 2, r * 2);
}
