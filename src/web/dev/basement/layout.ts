// Where everything in the basement is, in the art's own pixels. Like the offices, the room fills
// the window: a wide one for computers and a tall one for phones, both stretched to fit.
import type { Pose } from "../../office/art/art.ts";
import type { Box, Point } from "../../office/layout.ts";
import type { Thing } from "./where.ts";
import {
  AIRCON_SIZE, BEACON_SIZE, BENCH_SIZE, BREAKERS_SIZE, BUCKET_SIZE, CABINET_SIZE, CAGE_SIZE, COUNTER_SIZE, DIAL_SIZE, JUNK_SIZE, LOCKS_SIZE, LOGBOOK_SIZE,
  RACK_SIZE, SELF_SIZE, SHELVES_SIZE, SWITCHBOARD_SIZE, TANK_SIZE, THERMOMETER_SIZE,
} from "./art.ts";

export const WIDE = { w: 470, h: 270 };
export const TALL = { w: 250, h: 470 };

/** Where the tech can be, and how he looks there. */
export interface Spot {
  id: "seat" | "racks" | "coffee" | "counter" | "switchboard";
  walk: Point;
  at: Point;
  z: number;
  pose: Pose;
}

/** A drawing that stands on the floor: its top left, and the row it stands on. */
export interface Standing extends Point {
  base: number;
}

export interface BasementLayout {
  w: number;
  h: number;
  floor: number;
  tube: { from: number; to: number; y: number };
  lift: Box;
  beacon: Point;
  logbook: Point;
  aircon: Point;
  thermometer: Point;
  breakers: Point;
  locks: Point;
  dial: Point;
  racks: Standing[];
  riser: { x: number; top: number; bottom: number };
  cat: Point;
  tank: Standing;
  bucket: Standing;
  shelves: Standing;
  cabinet: Standing;
  bookshelf: Standing;
  switchboard: Standing;
  cooler: Standing;
  /** The tech's desk, seen from behind with its screen in sight. */
  desk: Point;
  self: Standing;
  printer: Standing;
  counter: Standing;
  junk: Standing;
  cage: Standing;
  plants: { art: "plant_tall" | "plant" | "plant_succulent"; x: number; base: number }[];
  vending: Standing | null;
  bench: Standing | null;
  /** An anti-static mat under the tech's desk. */
  rug: Box;
  /** Where the cables run over the floor: down from a rack, then across to the mat. */
  ramp: { x: number; top: number; turn: number; to: number };
  tree: Standing;
  spots: Record<Spot["id"], Spot>;
  /** Where the floor isn't free. */
  blocked: Box[];
  /** What can be clicked, and where. The tech isn't here, because he moves. */
  places: [Thing, Box][];
}

const stand = (id: Spot["id"], x: number, y: number, pose: Pose): Spot => ({ id, walk: { x, y }, at: { x, y }, z: y, pose });
const up = (x: number, base: number, h: number): Standing => ({ x, y: base - h, base });
/** The lowest rows of something that stands, which nobody walks through. */
const foot = ({ x, base }: Standing, w: number, deep = 10): Box => ({ x, y: base - deep, w, h: deep });
const boxOf = ({ x, y }: Point, { w, h }: { w: number; h: number }): Box => ({ x, y, w, h });

const fit = (width: number, height: number, room: typeof WIDE) => Math.min(width / room.w, height / room.h);
const isWide = (width: number, height: number) => fit(width, height, WIDE) >= fit(width, height, TALL);

/** Rounds a scale down to one where every pixel of the art is equally large. Same as the offices. */
export function crisp(scale: number, density: number): number {
  const exact = scale * density;
  const whole = Math.max(1, Math.floor(exact));
  return (exact - whole >= 0.5 && whole < 2 ? whole + 0.5 : whole) / density;
}
export const scaleFor = (width: number, height: number, density: number) => crisp(fit(width, height, isWide(width, height) ? WIDE : TALL), density);

export function arrange(width: number, height: number): BasementLayout {
  return isWide(width, height) ? wide(Math.max(WIDE.w, width), Math.max(WIDE.h, height)) : tall(Math.max(TALL.w, width), Math.max(TALL.h, height));
}

/** Desk spots, as in the offices: seen from behind, the chair in front. */
function deskSpots(desk: Point) {
  const middle = desk.x + 28;
  return { seat: { id: "seat", walk: { x: middle, y: desk.y + 58 }, at: { x: middle, y: desk.y + 53 }, z: desk.y + 46, pose: "seated_back" } satisfies Spot };
}

/** Straight down onto the mat if it is below, otherwise down to its middle and across to its nearer edge. */
function rampTo(x: number, top: number, rug: Box): BasementLayout["ramp"] {
  if (x >= rug.x + 4 && x <= rug.x + rug.w - 8) return { x, top, turn: rug.y, to: x };
  return { x, top, turn: rug.y + Math.round(rug.h / 2), to: x < rug.x ? rug.x : rug.x + rug.w };
}

function finish(layout: Omit<BasementLayout, "places" | "blocked">): BasementLayout {
  const l = layout;
  const places: [Thing, Box][] = [
    ["lift", l.lift],
    ["logbook", boxOf(l.logbook, LOGBOOK_SIZE)],
    ["thermometer", { x: l.aircon.x, y: l.aircon.y, w: Math.max(l.thermometer.x + THERMOMETER_SIZE.w, l.aircon.x + AIRCON_SIZE.w) - l.aircon.x, h: Math.max(l.thermometer.y + THERMOMETER_SIZE.h, l.aircon.y + AIRCON_SIZE.h) - l.aircon.y }],
    ["breakers", boxOf(l.breakers, BREAKERS_SIZE)],
    ["locks", boxOf(l.locks, LOCKS_SIZE)],
    ["dial", { ...boxOf(l.dial, DIAL_SIZE), h: 19 }],
    ["stop", { x: l.dial.x + 8, y: l.dial.y + 18, w: 16, h: 11 }],
    ["cables", { x: l.riser.x - 3, y: l.riser.top, w: 18, h: l.riser.bottom - l.riser.top }],
    ["racks", { x: l.racks[0]!.x, y: l.racks[0]!.y, w: l.racks.at(-1)!.x + RACK_SIZE.w - l.racks[0]!.x, h: RACK_SIZE.h }],
    ["patch", { x: l.racks.at(-1)!.x, y: l.racks.at(-1)!.y, w: RACK_SIZE.w, h: 16 }],
    ["self", boxOf(l.self, SELF_SIZE)],
    ["tank", boxOf({ x: l.tank.x, y: l.tank.y - 6 }, { w: TANK_SIZE.w, h: TANK_SIZE.h + 6 })],
    ["bucket", { x: l.bucket.x, y: l.bucket.y - 14, w: BUCKET_SIZE.w, h: BUCKET_SIZE.h + 14 }],
    ["shelves", boxOf(l.shelves, SHELVES_SIZE)],
    ["cabinet", boxOf(l.cabinet, CABINET_SIZE)],
    ["runbook", { x: l.bookshelf.x, y: l.bookshelf.y, w: 32, h: 48 }],
    ["switchboard", boxOf(l.switchboard, SWITCHBOARD_SIZE)],
    ["computer", { x: l.desk.x + 8, y: l.desk.y - 2, w: 40, h: 30 }],
    ["printer", { x: l.printer.x, y: l.printer.y, w: 28, h: 32 }],
    ["orders", { x: l.counter.x + COUNTER_SIZE.w - 32, y: l.counter.y - 14, w: 26, h: 20 }],
    ["junk", boxOf(l.junk, JUNK_SIZE)],
    ["cage", boxOf(l.cage, CAGE_SIZE)],
    ["tube", { x: l.tube.from, y: l.tube.y - 2, w: l.tube.to - l.tube.from, h: 11 }],
  ];
  const blocked: Box[] = [
    ...l.racks.map((rack) => foot(rack, RACK_SIZE.w, 14)),
    foot(l.tank, TANK_SIZE.w + BUCKET_SIZE.w + 4, 14), foot(l.shelves, SHELVES_SIZE.w, 14), foot(l.cabinet, CABINET_SIZE.w, 14), foot(l.bookshelf, 32, 14),
    foot(l.switchboard, SWITCHBOARD_SIZE.w, 12), foot(l.cooler, 16, 10), { x: l.desk.x, y: l.desk.y + 20, w: 56, h: 24 }, foot(l.self, SELF_SIZE.w, 6),
    foot(l.printer, 28, 10), foot(l.counter, COUNTER_SIZE.w, 14), foot(l.junk, JUNK_SIZE.w, 14), foot(l.cage, CAGE_SIZE.w, 12),
    ...l.plants.map(({ x, base }) => ({ x, y: base - 8, w: 22, h: 8 })),
    ...(l.vending ? [foot(l.vending, 28, 10)] : []), ...(l.bench ? [foot(l.bench, BENCH_SIZE.w, 8)] : []),
  ];
  return { ...l, places, blocked };
}

function wide(w: number, h: number): BasementLayout {
  const spare = h - WIDE.h;
  const floor = Math.round(100 + spare * 0.2);
  const back = floor + 12;
  // Along the wall, from the lift to the bookshelf. What doesn't fit the width is left out.
  const lift = { x: 6, y: floor - 53, w: 64, h: 56 };
  const right = w - 8;
  const bookshelf = up(right - 32, back, 48);
  const cabinet = up(bookshelf.x - 36, back, CABINET_SIZE.h);
  const dialX = cabinet.x - 40;
  const breakersX = dialX - 34;
  // Racks fill what's left between the lift and the tank, four at least.
  const tankX = (count: number) => 96 + count * 26 + 8;
  let count = 4;
  while (count < 8 && tankX(count + 1) + TANK_SIZE.w + BUCKET_SIZE.w + 52 < breakersX - 10) count++;
  const racks = Array.from({ length: count }, (_, i) => up(96 + i * 26, back, RACK_SIZE.h));
  const last = racks.at(-1)!;
  const tank = up(tankX(count), back, TANK_SIZE.h);
  const bucket = up(tank.x + TANK_SIZE.w + 3, back, BUCKET_SIZE.h);
  const shelves = up(bucket.x + BUCKET_SIZE.w + 6, back, SHELVES_SIZE.h);

  // The floor: switchboard on the left, the tech's desk in the middle with the printer, junk on the right, the help desk in front.
  const middle = Math.round(w / 2);
  const deskRow = Math.round(floor + 46 + spare * 0.3);
  const desk = { x: middle - 34, y: deskRow };
  const counterBase = h - 8;
  const counter = up(middle - COUNTER_SIZE.w / 2 - 6, counterBase, COUNTER_SIZE.h);
  const switchboard = up(18, Math.round(floor + 112 + spare * 0.5), SWITCHBOARD_SIZE.h);
  const vending = up(8, floor + 58, 52);
  const cooler = up(42, floor + 52, 36);
  const junk = up(right - JUNK_SIZE.w - 46, Math.round(h - 34 - spare * 0.2), JUNK_SIZE.h);
  const cage = up(right - CAGE_SIZE.w, junk.base + 4, CAGE_SIZE.h);
  const printer = up(desk.x + 62, desk.y + 44, 32);
  const self = up(desk.x - 13, desk.y + 44, SELF_SIZE.h);
  const bench = up(printer.x + 44, desk.y + 40, BENCH_SIZE.h);
  const { seat } = deskSpots(desk);
  const rug = { x: desk.x - 26, y: desk.y + 12, w: 130, h: 50 };

  return finish({
    w, h, floor,
    tube: { from: 0, to: w, y: 7 },
    lift, beacon: { x: lift.x + 26, y: lift.y - 14 }, logbook: { x: lift.x + lift.w + 6, y: floor - 46 },
    aircon: { x: tank.x - 4, y: 20 }, thermometer: { x: tank.x + 40, y: 22 },
    breakers: { x: breakersX, y: floor - 64 }, locks: { x: dialX - 4, y: floor - 86 }, dial: { x: dialX, y: floor - 58 },
    racks, riser: { x: last.x + 6, top: 0, bottom: last.y + 2 }, cat: { x: racks[Math.min(2, count - 2)]!.x, y: last.y - 16 },
    tank, bucket, shelves, cabinet, bookshelf, switchboard, cooler, desk, self, printer, counter, junk, cage,
    plants: [{ art: "plant_tall", x: 4, base: h - 6 }, ...(w > 520 ? [{ art: "plant" as const, x: shelves.x + 46, base: back + 2 }] : [])],
    vending, bench: bench.x + BENCH_SIZE.w < junk.x - 4 || bench.base < junk.y ? bench : null,
    rug,
    ramp: rampTo(racks[Math.floor(count / 2)]!.x + 10, back + 7, rug),
    tree: up(Math.round(w * 0.2) - 4, h - 6, 64),
    spots: {
      seat,
      racks: stand("racks", racks[1]!.x + 13, back + 14, "walking_back"),
      coffee: stand("coffee", cooler.x + 26, cooler.base + 10, "holding_coffee"),
      counter: stand("counter", counter.x + 50, counter.y - 3, "standing"),
      switchboard: stand("switchboard", switchboard.x + 21, switchboard.base + 12, "walking_back"),
    },
  });
}

function tall(w: number, h: number): BasementLayout {
  const spare = h - TALL.h;
  const floor = Math.round(126 + spare * 0.06);
  const back = floor + 12;
  const lift = { x: 4, y: floor - 53, w: 64, h: 56 };
  const racks = [0, 1, 2].map((i) => up(74 + i * 26, back, RACK_SIZE.h));
  const last = racks.at(-1)!;
  const tank = up(last.x + 32, back, TANK_SIZE.h);
  const bucket = up(tank.x + TANK_SIZE.w + 3, back, BUCKET_SIZE.h);
  const right = w - 6;
  // On the wall above them, small things in a row.
  const locks = { x: 74, y: 18 };
  const breakers = { x: locks.x + 46, y: 14 };
  const dial = { x: right - 34, y: 16 };
  const row = (share: number) => Math.round(floor + share * (h - floor));
  const shelves = up(8, row(0.36), SHELVES_SIZE.h);
  const cabinet = up(shelves.x + 46, row(0.36), CABINET_SIZE.h);
  const bookshelf = up(cabinet.x + 38, row(0.36), 48);
  const switchboard = up(right - SWITCHBOARD_SIZE.w, row(0.36), SWITCHBOARD_SIZE.h);
  const desk = { x: Math.round(w / 2) - 40, y: row(0.5) };
  const printer = up(desk.x + 62, desk.y + 44, 32);
  const self = up(desk.x - 13, desk.y + 44, SELF_SIZE.h);
  const cooler = up(10, row(0.66), 36);
  const junk = up(8, row(0.83), JUNK_SIZE.h);
  const cage = up(right - CAGE_SIZE.w, row(0.83), CAGE_SIZE.h);
  const counter = up(Math.round(w / 2) - COUNTER_SIZE.w / 2, h - 8, COUNTER_SIZE.h);
  const { seat } = deskSpots(desk);
  const rug = { x: desk.x - 22, y: desk.y + 12, w: 124, h: 48 };
  return finish({
    w, h, floor,
    tube: { from: 0, to: w, y: 4 },
    lift, beacon: { x: lift.x + 26, y: lift.y - 14 }, logbook: { x: dial.x - 18, y: 18 },
    aircon: { x: tank.x - 2, y: floor - 70 }, thermometer: { x: right - 10, y: floor - 64 },
    breakers, locks, dial,
    racks, riser: { x: last.x + 6, top: 0, bottom: last.y + 2 }, cat: { x: racks[1]!.x, y: last.y - 16 },
    tank, bucket, shelves, cabinet, bookshelf, switchboard, cooler, desk, self, printer, counter, junk, cage,
    plants: [{ art: "plant_tall", x: right - 22, base: h - 6 }],
    vending: null, bench: null,
    rug,
    ramp: rampTo(racks[2]!.x + 10, back + 7, rug),
    tree: up(4, h - 4, 64),
    spots: {
      seat,
      racks: stand("racks", racks[1]!.x + 12, back + 14, "walking_back"),
      coffee: stand("coffee", cooler.x + 26, cooler.base + 10, "holding_coffee"),
      counter: stand("counter", counter.x + 50, counter.y - 3, "standing"),
      switchboard: stand("switchboard", switchboard.x + 20, switchboard.base + 12, "walking_back"),
    },
  });
}
