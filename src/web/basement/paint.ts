// Draws the basement, one whole picture at a time, at the size of the art. Everything that
// shows the Mac is drawn again for every picture, because it changes all the time.
import { blank, drawn, person as figureOf, picture, type Picture } from "../office/art/art.ts";
import { decoration, dressed, petHat, TWINKLE_MS } from "../office/christmas.ts";
import { mix, shade } from "../office/colour.ts";
import { question } from "../office/paint.ts";
import { drawFloor, drawWall } from "../office/surfaces.ts";
import type { Thing } from "./things.ts";
import {
  aircon, beacon, bench, breakers, bucket, cabinet, cage, counter, dial, junk, LED, LINE, logbook, padlocks, rack, riser, selfServer, shelves, switchboard,
  tank, TECH_LOOK, thermometer, tube, AIRCON_SIZE, BREAKERS_SIZE, BUCKET_SIZE, CABINET_SIZE, CAGE_SIZE, COUNTER_SIZE, DIAL_SIZE, JUNK_SIZE,
  LOCKS_SIZE, LOGBOOK_SIZE, BENCH_SIZE, RACK_SIZE, SELF_SIZE, SHELVES_SIZE, SWITCHBOARD_SIZE, TANK_SIZE, THERMOMETER_SIZE,
} from "./art.ts";
import type { BasementLayout } from "./layout.ts";
import { inBreakerOrder } from "../lib/basement-text.ts";
import type { BasementState } from "../lib/basement.ts";
import type { Tech } from "./tech.ts";

type Pen = CanvasRenderingContext2D;

/** What the pointer can be on: also what only has a name. */
export type Pointed = Thing | "cat" | "vending" | "bench";

export interface BasementView {
  data: BasementState;
  /** How many work orders wait for the owner. */
  waiting: number;
  christmas: boolean;
  /** What the pointer is on. */
  hover: Pointed | null;
  /** How far the lift's doors are open, from 0 to 2. */
  lift: number;
  still: boolean;
}

interface Light {
  x: number;
  y: number;
  r: number;
  colour: string;
}

const WALL = "#3b4152";
const FLOOR = "#9ea5ae";
const GB = 1024 ** 3;

function shadow(pen: Pen, middle: number, base: number, w: number) {
  pen.fillStyle = "#00000038";
  pen.fillRect(Math.round(middle - w / 2), Math.round(base) - 2, w, 3);
  pen.fillRect(Math.round(middle - w / 2) + 2, Math.round(base) + 1, w - 4, 1);
}

/** The drawing as a bright shape, to show around what the pointer is on. */
function brightOf(drawing: Picture, scratch: [Picture, Pen]): Picture {
  const [shape, pen] = scratch;
  if (shape.width !== drawing.width || shape.height !== drawing.height) Object.assign(shape, { width: drawing.width, height: drawing.height });
  pen.globalCompositeOperation = "source-over";
  pen.clearRect(0, 0, shape.width, shape.height);
  pen.drawImage(drawing, 0, 0);
  pen.globalCompositeOperation = "source-in";
  pen.fillStyle = "#fff6c9";
  pen.fillRect(0, 0, shape.width, shape.height);
  return shape;
}

const glow = (pen: Pen, { x, y, r, colour }: Light, strength: string) => {
  const light = pen.createRadialGradient(x, y, 1, x, y, r);
  light.addColorStop(0, colour + strength);
  light.addColorStop(1, `${colour}00`);
  pen.fillStyle = light;
  pen.fillRect(x - r, y - r, r * 2, r * 2);
};

let glass: { x: number; y: number; w: number; h: number } | null = null;
/** Where the screen is in the drawing of a desk seen from behind. */
function screenOf() {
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

export class BasementPainter {
  private room: Picture | null = null;
  private roomKey = "";
  /** One canvas for each thing that's drawn in code, so it can light up when pointed at. */
  private pads = new Map<string, [Picture, Pen]>();
  private sheets: [Picture, Pen][] = [];
  private scratch: [Picture, Pen] | null = null;

  private pad(id: string, w: number, h: number): [Picture, Pen] {
    let pad = this.pads.get(id);
    if (!pad) this.pads.set(id, (pad = blank(w, h)));
    if (pad[0].width !== w || pad[0].height !== h) Object.assign(pad[0], { width: w, height: h });
    pad[1].clearRect(0, 0, w, h);
    return pad;
  }

  private sheet(i: number, w: number, h: number): [Picture, Pen] {
    const sheet = (this.sheets[i] ??= blank(w, h));
    if (sheet[0].width !== w || sheet[0].height !== h) Object.assign(sheet[0], { width: w, height: h });
    sheet[1].globalCompositeOperation = "source-over";
    sheet[1].clearRect(0, 0, w, h);
    return sheet;
  }

  paint(out: Pen, layout: BasementLayout, tech: Tech, view: BasementView, now: number) {
    const { w, h, floor } = layout;
    const { data, christmas } = view;
    const time = view.still ? 0 : now;
    const key = `${w} ${h} ${floor} ${christmas}`;
    if (key !== this.roomKey) [this.room, this.roomKey] = [this.drawRoom(layout, christmas), key];
    const [canvas, pen] = this.sheet(0, w, h);
    pen.drawImage(this.room!, 0, 0);
    const lights: Light[] = [];
    this.scratch ??= blank(1, 1);
    const stamp = (drawing: Picture, x: number, y: number, id?: string) => {
      [x, y] = [Math.round(x), Math.round(y)];
      if (id && view.hover && (id === view.hover || id.startsWith(`${view.hover}-`))) {
        const bright = brightOf(drawing, this.scratch!);
        for (const [dx, dy] of [[-1, 0], [1, 0], [0, -1], [0, 1], [-1, -1], [1, 1], [-1, 1], [1, -1]] as const) pen.drawImage(bright, x + dx, y + dy);
      }
      pen.drawImage(drawing, x, y);
    };
    /** Draws something with code onto its own canvas, then puts it in the room. */
    const drawThing = (id: string, x: number, y: number, size: { w: number; h: number }, draw: (pen: Pen) => void, margin = { x: 0, y: 0 }) => {
      const [pad, padPen] = this.pad(id, size.w + margin.x * 2, size.h + margin.y * 2);
      padPen.save();
      padPen.translate(margin.x, margin.y);
      draw(padPen);
      padPen.restore();
      stamp(pad, x - margin.x, y - margin.y, id);
    };
    const m = data.metrics;

    // ---- On the wall.
    stamp(picture("door", Math.round(view.lift)), layout.lift.x, layout.lift.y, "lift");
    let beaconColour = LED.green;
    drawThing("beacon", layout.beacon.x, layout.beacon.y, { w: 12, h: 10 }, (p) => void (beaconColour = beacon(p, 0, 0, data.health, data.paused, time)));
    lights.push({ x: layout.beacon.x + 6, y: layout.beacon.y + 4, r: data.health === "good" && !data.paused ? 22 : 34, colour: beaconColour });
    drawThing("logbook", layout.logbook.x, layout.logbook.y, LOGBOOK_SIZE, (p) => logbook(p, 0, 0));
    drawThing("thermometer", layout.aircon.x, layout.aircon.y, AIRCON_SIZE, (p) => aircon(p, 0, 0, m.thermal, time), { x: 2, y: 10 });
    // The air drifts below the unit, so it's drawn outside its pad.
    drawThing("thermometer-glass", layout.thermometer.x, layout.thermometer.y, THERMOMETER_SIZE, (p) => thermometer(p, 0, 0, m.thermal));
    drawThing("breakers", layout.breakers.x, layout.breakers.y, { w: BREAKERS_SIZE.w + 3, h: BREAKERS_SIZE.h }, (p) =>
      breakers(p, 0, 0, inBreakerOrder(data.startup).slice(0, 10).map(({ on, protected: guarded, orphan }) => ({ on, taped: Boolean(guarded), orphan }))));
    drawThing("locks", layout.locks.x, layout.locks.y, LOCKS_SIZE, (p) => padlocks(p, 0, 0, data.locks.map(({ locked }) => locked)));
    drawThing("dial", layout.dial.x, layout.dial.y, DIAL_SIZE, (p) => dial(p, 0, 0, data.mode, data.paused, time));
    if (view.hover === "stop") {
      pen.strokeStyle = "#fff6c9";
      pen.strokeRect(layout.dial.x + 8.5, layout.dial.y + 18.5, 15, 10);
    }
    if (data.paused) lights.push({ x: layout.dial.x + 16, y: layout.dial.y + 22, r: 16, colour: LED.red });
    drawThing("cables", layout.riser.x - 2, layout.riser.top, { w: 22, h: layout.riser.bottom - layout.riser.top }, (p) => riser(p, 2, 0, layout.riser.bottom - layout.riser.top, time));

    // ---- What stands on the floor, furthest away first.
    const items: { z: number; draw(): void }[] = [];
    const add = (z: number, draw: () => void) => void items.push({ z, draw });
    layout.racks.forEach((spot, i) => {
      add(spot.base, () => {
        shadow(pen, spot.x + RACK_SIZE.w / 2, spot.base, RACK_SIZE.w);
        const last = i === layout.racks.length - 1;
        drawThing(last ? "patch" : `racks-${i}`, spot.x, spot.y, RACK_SIZE, (p) => {
          const glows = rack(p, 0, 0, { busy: m.cpu, index: i, last, gpu: m.gpu ?? 0, christmas, now: time });
          if (i % 2 === 0 && glows[0]) lights.push({ x: spot.x + 16, y: spot.y + 30, r: 16, colour: glows[0].colour });
        });
      });
    });
    // The cat sleeps on the warmest rack.
    add(layout.racks[0]!.base + 0.1, () => {
      const art = "cat_sleep";
      const drawing = picture(art, view.still ? 0 : Math.floor(now / 750) % 4);
      stamp(drawing, layout.cat.x, layout.cat.y + 2, "cat");
      if (christmas) {
        const { hat, x, y } = petHat(art, drawing, 0);
        pen.drawImage(hat, layout.cat.x + x, layout.cat.y + 2 + y);
      }
    });
    add(layout.tank.base, () => {
      shadow(pen, layout.tank.x + TANK_SIZE.w / 2, layout.tank.base, TANK_SIZE.w);
      drawThing("tank", layout.tank.x, layout.tank.y, TANK_SIZE, (p) => tank(p, 0, 0, m.memory.used / m.memory.total, m.memory.pressure, time), { x: 4, y: 6 });
    });
    add(layout.bucket.base, () => {
      shadow(pen, layout.bucket.x + 7, layout.bucket.base, 14);
      drawThing("bucket", layout.bucket.x, layout.bucket.y, BUCKET_SIZE, (p) => bucket(p, 0, 0, m.swap.used / (8 * GB), m.swap.growing, time), { x: 0, y: 14 });
    });
    add(layout.shelves.base, () => {
      shadow(pen, layout.shelves.x + SHELVES_SIZE.w / 2, layout.shelves.base, SHELVES_SIZE.w);
      drawThing("shelves", layout.shelves.x, layout.shelves.y, SHELVES_SIZE, (p) => shelves(p, 0, 0, 1 - m.disk.free / m.disk.total));
    });
    add(layout.cabinet.base, () => {
      shadow(pen, layout.cabinet.x + CABINET_SIZE.w / 2, layout.cabinet.base, CABINET_SIZE.w);
      drawThing("cabinet", layout.cabinet.x, layout.cabinet.y, CABINET_SIZE, (p) => cabinet(p, 0, 0));
    });
    add(layout.bookshelf.base, () => {
      shadow(pen, layout.bookshelf.x + 16, layout.bookshelf.base, 32);
      stamp(picture("bookshelf"), layout.bookshelf.x, layout.bookshelf.y, "runbook");
      // The runbook: two red binders at the front.
      for (const [dx, colour] of [[6, "#d8402f"], [11, "#e5a02f"]] as const) {
        pen.fillStyle = LINE;
        pen.fillRect(layout.bookshelf.x + dx - 1, layout.bookshelf.y + 22, 6, 13);
        pen.fillStyle = colour;
        pen.fillRect(layout.bookshelf.x + dx, layout.bookshelf.y + 23, 4, 11);
        pen.fillStyle = "#f2efe4";
        pen.fillRect(layout.bookshelf.x + dx + 1, layout.bookshelf.y + 26, 2, 3);
      }
    });
    add(layout.switchboard.base, () => {
      shadow(pen, layout.switchboard.x + SWITCHBOARD_SIZE.w / 2, layout.switchboard.base, SWITCHBOARD_SIZE.w);
      drawThing("switchboard", layout.switchboard.x, layout.switchboard.y, SWITCHBOARD_SIZE, (p) =>
        switchboard(p, 0, 0, data.processes.map(({ cpu, protected: guarded }) => ({ busy: cpu, guarded: Boolean(guarded) })), time));
    });
    add(layout.cooler.base, () => {
      shadow(pen, layout.cooler.x + 8, layout.cooler.base, 16);
      stamp(picture("water_cooler", view.still ? 0 : Math.floor(now / 900) % 5), layout.cooler.x, layout.cooler.y);
    });
    // The tech's desk, from behind, with his screen in sight.
    const { desk } = layout;
    add(desk.y + 42, () => {
      shadow(pen, desk.x + 28, desk.y + 44, 56);
      const working = !data.paused;
      const screenColour = data.health === "good" ? "#58d07a" : data.health === "warn" ? "#ffc24a" : "#ff6a5a";
      stamp(picture("desk_north", 0, { j: working ? "#0f2a22" : "#14141f", J: working ? "#0f2a22" : "#14141f" }), desk.x, desk.y, "computer");
      pen.drawImage(picture("desk_cup"), desk.x + 42, desk.y + 24);
      if (working) {
        // How the Mac is doing, on his screen: three bars and a light.
        const s = screenOf();
        const bars = [m.cpu, m.memory.used / m.memory.total, 1 - m.disk.free / m.disk.total];
        bars.forEach((share, i) => {
          const width = Math.max(1, Math.round((s.w - 6) * share));
          pen.fillStyle = share > 0.85 ? "#ff6a5a" : share > 0.7 ? "#ffc24a" : "#58d07a";
          pen.fillRect(desk.x + s.x + 2, desk.y + s.y + 2 + i * 2, width, 1);
        });
        pen.fillStyle = screenColour;
        pen.fillRect(desk.x + s.x + s.w - 3, desk.y + s.y + 2, 1, 1);
        lights.push({ x: desk.x + 28, y: desk.y + 8, r: 28, colour: screenColour });
      }
      if (christmas) {
        pen.fillStyle = Math.floor(time / TWINKLE_MS) % 2 ? "#ff5a4a" : "#62d0ff";
        for (let i = 0; i < 6; i++) pen.fillRect(desk.x + 6 + i * 8, desk.y + 34, 1, 1);
      }
    });
    add(desk.y + 58, () => stamp(picture("desk_chair"), desk.x + 12, desk.y + 41));
    add(layout.self.base, () => drawThing("self", layout.self.x, layout.self.y, SELF_SIZE, (p) => selfServer(p, 0, 0, time)));
    add(layout.printer.base, () => {
      shadow(pen, layout.printer.x + 14, layout.printer.base, 28);
      const printing = data.tech.state === "acting" || data.tech.state === "thinking";
      stamp(picture("printer", printing && !view.still ? Math.floor(now / 160) % 9 : 0), layout.printer.x, layout.printer.y, "printer");
      // The paper, folded on the floor in front of it: a fold for every two things done.
      const folds = Math.min(6, Math.ceil(data.happenings.length / 2));
      for (let i = 0; i < folds; i++) {
        const fx = layout.printer.x + 6 + (i % 2), fy = layout.printer.base - 1 - i * 2;
        pen.fillStyle = LINE;
        pen.fillRect(fx - 1, fy - 1, 18, 3);
        pen.fillStyle = i % 2 ? "#f5f1e2" : "#e2f0dc";
        pen.fillRect(fx, fy, 16, 1);
      }
    });
    add(layout.counter.base, () => {
      shadow(pen, layout.counter.x + COUNTER_SIZE.w / 2, layout.counter.base, COUNTER_SIZE.w);
      drawThing("counter", layout.counter.x, layout.counter.y, COUNTER_SIZE, (p) => counter(p, 0, 0, view.waiting, view.hover === "orders", time), { x: 0, y: 14 });
      if (view.waiting) lights.push({ x: layout.counter.x + COUNTER_SIZE.w - 10, y: layout.counter.y - 6, r: 12, colour: LED.amber });
    });
    add(layout.junk.base, () => {
      const gigabytes = data.reclaimable.reduce((sum, { bytes }) => sum + bytes, 0) / GB;
      drawThing("junk", layout.junk.x, layout.junk.y, JUNK_SIZE, (p) => junk(p, 0, 0, gigabytes));
    });
    add(layout.cage.base, () => {
      shadow(pen, layout.cage.x + CAGE_SIZE.w / 2, layout.cage.base, CAGE_SIZE.w);
      drawThing("cage", layout.cage.x, layout.cage.y, CAGE_SIZE, (p) => cage(p, 0, 0, data.cage.length, time));
    });
    if (layout.vending) {
      const { x, y, base } = layout.vending;
      add(base, () => {
        shadow(pen, x + 14, base, 28);
        stamp(picture("vending_machine", view.still ? 0 : Math.floor(now / 200) % 25), x, y, "vending");
        lights.push({ x: x + 14, y: y + 20, r: 18, colour: "#9fd8ff" });
      });
    }
    if (layout.bench) {
      const { x, y, base } = layout.bench;
      add(base, () => {
        shadow(pen, x + BENCH_SIZE.w / 2, base, BENCH_SIZE.w - 6);
        drawThing("bench", x, y, BENCH_SIZE, (p) => bench(p, 0, 0, time));
        lights.push({ x: x + BENCH_SIZE.w - 10, y: y + 8, r: 16, colour: "#ffd98a" });
      });
    }
    for (const { art, x, base } of layout.plants) {
      const drawing = picture(art);
      add(base, () => {
        shadow(pen, x + drawing.width / 2, base, drawing.width - 4);
        stamp(drawing, x, base - drawing.height);
      });
    }
    if (christmas) {
      const tree = decoration("tree");
      add(layout.tree.base, () => {
        shadow(pen, layout.tree.x + tree.w / 2, layout.tree.base, tree.w - 8);
        stamp(drawn(tree, view.still ? 0 : Math.floor(now / TWINKLE_MS)), layout.tree.x, layout.tree.base - tree.h);
      });
      lights.push({ x: layout.tree.x + tree.w / 2, y: layout.tree.base - 30, r: 30, colour: "#ffcf7a" });
    }
    // The tech.
    add(tech.z, () => {
      const look = christmas ? dressed(TECH_LOOK, "pm") : TECH_LOOK;
      const figure = figureOf(look, tech.pose, tech.frame(now));
      const at = tech.where();
      if (/walking|standing|holding/.test(tech.pose)) shadow(pen, at.x, at.y, 20);
      stamp(figure.picture, at.x - figure.x, at.y - figure.y, "tech");
      if (tech.carrying && tech.pose !== "walking_back") {
        const [x, y] = [Math.round(at.x) - 7, Math.round(at.y) - 24];
        pen.fillStyle = LINE;
        pen.fillRect(x - 1, y - 2, 14, 13);
        pen.fillStyle = "#8b5a2b";
        pen.fillRect(x, y - 1, 12, 11);
        pen.fillStyle = "#f5f1e2";
        pen.fillRect(x + 1, y + 1, 10, 8);
        pen.fillStyle = "#a9a28c";
        for (const line of [3, 5, 7]) pen.fillRect(x + 3, y + line, 6, 1);
        pen.fillStyle = "#a7adb5";
        pen.fillRect(x + 4, y - 2, 4, 2);
      }
    });
    items.sort((a, b) => a.z - b.z).forEach(({ draw }) => draw());

    // The tube runs along the ceiling, in front of everything on the wall.
    drawThing("tube", layout.tube.from, layout.tube.y - 3, { w: layout.tube.to - layout.tube.from, h: 18 }, (p) =>
      tube(p, 0, layout.tube.to - layout.tube.from, 3, m.network.down, m.network.up, time, christmas));

    // ---- Light: a basement has no windows, so the ceiling lights and the machines are all there is.
    const [shades, shadePen] = this.sheet(1, w, h);
    shadePen.fillStyle = data.paused ? "#8c86b4" : "#c4c8de";
    shadePen.fillRect(0, 0, w, h);
    for (const x of this.ceilingLights(w)) glow(shadePen, { x, y: floor + 10, r: 90, colour: "#ffffff" }, "ff");
    for (const light of lights) glow(shadePen, { ...light, r: light.r * 2, colour: mix("#ffffff", light.colour, 0.3) }, "ff");
    pen.globalCompositeOperation = "multiply";
    pen.drawImage(shades, 0, 0);
    pen.globalCompositeOperation = "screen";
    for (const light of lights) glow(pen, light, "40");
    pen.globalCompositeOperation = "source-over";
    out.drawImage(canvas, 0, 0);

    // Signs over his head, which the dark doesn't dim.
    const at = tech.where();
    if (data.tech.state === "waiting" && tech.settled) question(out, at.x, at.y - 68 + Math.round(Math.sin(time / 350) * 2));
    if (data.tech.state === "thinking" && tech.settled)
      for (let i = 0; i < 3; i++) {
        const on = Math.floor(time / 400) % 4 > i;
        out.fillStyle = LINE;
        out.fillRect(Math.round(at.x) - 7 + i * 5, Math.round(at.y) - 66, 4, 4);
        out.fillStyle = on ? "#dfe6ff" : "#6a7090";
        out.fillRect(Math.round(at.x) - 6 + i * 5, Math.round(at.y) - 65, 2, 2);
      }
  }

  private ceilingLights = (w: number) => {
    const count = Math.max(2, Math.round(w / 160));
    return Array.from({ length: count }, (_, i) => Math.round(((i + 0.5) / count) * w));
  };

  /** Wall, floor and the ceiling lights, which don't change. */
  private drawRoom(layout: BasementLayout, christmas: boolean): Picture {
    const { w, h, floor } = layout;
    const [canvas, pen] = blank(w, h);
    drawWall(pen, { x: 0, y: 0, w, h: floor }, "bricks", WALL, "#6b5a4a");
    // A low concrete ceiling, with pipes.
    pen.fillStyle = shade(WALL, -2.5);
    pen.fillRect(0, 0, w, 4);
    pen.fillStyle = shade(WALL, -1.2);
    pen.fillRect(0, 4, w, 1);
    for (const x of this.ceilingLights(w)) {
      pen.fillStyle = LINE;
      pen.fillRect(x - 17, 0, 34, 4);
      pen.fillStyle = "#f4f6ff";
      pen.fillRect(x - 16, 1, 32, 2);
    }
    // Skirting.
    pen.fillStyle = shade(WALL, -3);
    pen.fillRect(0, floor - 5, w, 5);
    pen.fillStyle = shade(WALL, 1.5);
    pen.fillRect(0, floor - 6, w, 1);
    drawFloor(pen, { x: 0, y: floor, w, h: h - floor }, "tiles", FLOOR);
    pen.fillStyle = "#00000040";
    pen.fillRect(0, floor, w, 3);
    // The anti-static mat under the tech's desk.
    const { rug, ramp } = layout;
    pen.fillStyle = LINE;
    pen.fillRect(rug.x - 1, rug.y - 1, rug.w + 2, rug.h + 2);
    pen.fillStyle = "#3d5a52";
    pen.fillRect(rug.x, rug.y, rug.w, rug.h);
    pen.fillStyle = "#4f7268";
    pen.fillRect(rug.x + 2, rug.y + 2, rug.w - 4, 1);
    for (let x = rug.x + 4; x < rug.x + rug.w - 4; x += 6) for (let y = rug.y + 5; y < rug.y + rug.h - 3; y += 6) pen.fillRect(x, y, 1, 1);
    // Cables over the floor, under a rubber cover, from the racks to the desk.
    const across = { x: Math.min(ramp.x, ramp.to), w: Math.abs(ramp.to - ramp.x) + 4 };
    pen.fillStyle = LINE;
    pen.fillRect(ramp.x - 1, ramp.top, 6, ramp.turn - ramp.top + 5);
    if (across.w > 4) pen.fillRect(across.x, ramp.turn - 1, across.w, 6);
    pen.fillStyle = "#4a4f5c";
    pen.fillRect(ramp.x, ramp.top, 4, ramp.turn - ramp.top + 4);
    if (across.w > 4) pen.fillRect(across.x, ramp.turn, across.w, 4);
    pen.fillStyle = "#e8c23a";
    for (let y = ramp.top + 2; y < ramp.turn - 2; y += 6) pen.fillRect(ramp.x + 1, y, 2, 2);
    for (let x = across.x + 6; x < across.x + across.w - 2; x += 6) pen.fillRect(x, ramp.turn + 1, 2, 2);
    // Yellow and black tape in front of the racks, where nobody should stand long.
    const first = layout.racks[0]!, last = layout.racks.at(-1)!;
    for (let x = first.x - 2; x < last.x + RACK_SIZE.w + 2; x++) {
      pen.fillStyle = Math.floor(x / 3) % 2 ? "#e8c23a" : "#2a2a2e";
      pen.fillRect(x, first.base + 4, 1, 2);
    }
    if (christmas) {
      // Paper snowflakes taped to the wall.
      for (let i = 0; i < Math.floor(w / 90); i++) {
        const x = 40 + i * 90 + ((i * 37) % 30), y = 30 + ((i * 53) % 30);
        pen.fillStyle = "#f2f6ff";
        for (const [dx, dy] of [[0, -3], [0, 3], [-3, 0], [3, 0], [0, 0], [-2, -2], [2, 2], [-2, 2], [2, -2]] as const) pen.fillRect(x + dx, y + dy, 1, 1);
      }
    }
    return canvas;
  }
}
