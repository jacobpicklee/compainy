// Where everything in the suite is, in the art's own pixels. Like the offices, it fills the
// window: a wide room for computers and a tall one for phones, both stretched to fit.
import { crisp, type Box, type Point } from "../office/layout.ts";

export const WIDE = { w: 470, h: 270 };
export const TALL = { w: 250, h: 470 };

export const SIZES = {
  desk: [112, 44], chair: [44, 58], tree: [46, 84], mirror: [30, 54], model: [40, 44], cushion: [44, 16], bowls: [30, 9], yarn: [14, 11], portrait: [38, 44], clock: [22, 40],
  fish_tank: [56, 44], meeting_sofa: [80, 28], floor_lamp: [16, 48], plant_tall: [24, 40], plant_flower: [24, 24], bookshelf: [32, 48], christmas: [39, 64], presents: [37, 19],
} as const;
export type Art = keyof typeof SIZES;

/** What stands on the floor or hangs on the wall. */
export interface Piece extends Box {
  art: Art;
  /** The row it stands on. */
  z: number;
}

/** Somewhere a cat likes to be, and where it jumps up from. */
export interface Perch {
  id: string;
  walk: Point;
  at: Point;
  z: number;
  does: "sit" | "sleep";
  /** Looks to the left. */
  west: boolean;
}

export const ROW = 15;
const HEAD = 15;

export interface SuiteLayout {
  w: number;
  h: number;
  floor: number;
  windows: Box[];
  rugs: Box[];
  lift: Box;
  clock: Box;
  /** The mail slots: one row for each company, like the building outside. */
  slots: Box;
  /** How many of them have a row of their own. */
  shown: number;
  /** The glass pipe next to them that goes down through the floor. */
  pipe: Box;
  desk: Box;
  /** The papers on it. */
  papers: Box;
  owner: Point;
  things: Piece[];
  perches: Perch[];
  /** Where the mail cat takes a card, and where it lets go of it. */
  pickup: Point;
  chute: Point;
  blocked: Box[];
}

const fit = (width: number, height: number, room: typeof WIDE) => Math.min(width / room.w, height / room.h);
const isWide = (width: number, height: number) => fit(width, height, WIDE) >= fit(width, height, TALL);
export const scaleFor = (width: number, height: number, density: number) => crisp(fit(width, height, isWide(width, height) ? WIDE : TALL), density);

export function arrange(width: number, height: number, companies: number, christmas: boolean): SuiteLayout {
  return isWide(width, height) ? wide(Math.max(WIDE.w, width), Math.max(WIDE.h, height), companies, christmas) : tall(Math.max(TALL.w, width), Math.max(TALL.h, height), companies, christmas);
}

/** Furniture so far, and the floor it takes up. */
function furnish() {
  const things: Piece[] = [], blocked: Box[] = [];
  const put = (art: Art, x: number, base: number, deep = 12): Piece => {
    const [w, h] = SIZES[art];
    const piece = { art, x: Math.round(x), y: Math.round(base) - h, w, h, z: Math.round(base) };
    things.push(piece);
    if (deep) blocked.push({ x: piece.x, y: piece.z - deep, w, h: deep });
    return piece;
  };
  return { things, blocked, put };
}

const on = (id: string, x: number, y: number, z: number, walk: Point, does: Perch["does"], west = true): Perch => ({ id, at: { x, y }, z, walk, does, west });

/** The desk with who sits at it, and the rug it stands on. */
function deskAt({ things, blocked, put }: ReturnType<typeof furnish>, middle: number, y: number) {
  const [w, h] = SIZES.desk;
  const desk = { x: Math.round(middle - w / 2), y, w, h };
  things.push({ art: "chair", x: middle - 22, y: y - 56, w: 44, h: 58, z: y + 8 });
  put("desk", desk.x, y + h, 38);
  // Room for the chair.
  blocked.push({ x: middle - 24, y: y - 8, w: 48, h: 20 });
  return {
    desk, papers: { x: desk.x + 14, y: y - 8, w: 22, h: 18 }, owner: { x: middle, y: y + 7 },
    perch: on("desk", desk.x + 94, y + 9, y + h + 1, { x: desk.x + w + 14, y: y + h - 6 }, "sleep"),
    pickup: { x: desk.x - 14, y: y + h - 2 },
  };
}

/** The slots with the pipe next to them. */
function mail(x: number, y: number, w: number, floor: number, companies: number) {
  const most = Math.max(1, Math.floor((floor - 12 - y - HEAD) / ROW));
  const shown = companies > most ? most - 1 : companies;
  const rows = Math.max(1, Math.min(companies, most));
  return { slots: { x, y, w, h: HEAD + rows * ROW + 3 }, shown, pipe: { x: x + w + 5, y: 0, w: 14, h: floor + 9 } };
}
/** One of the rows. The last one may stand for all that have no row. */
export const slotAt = ({ slots }: Pick<SuiteLayout, "slots">, i: number): Box => ({ x: slots.x + 3, y: slots.y + HEAD + i * ROW, w: slots.w - 6, h: ROW - 1 });

function wide(w: number, h: number, companies: number, christmas: boolean): SuiteLayout {
  const room = furnish();
  const { put } = room;
  const spare = h - WIDE.h;
  const floor = Math.round(106 + spare * 0.2);
  const back = floor + 12;
  const lift = { x: w - 70, y: floor - 53, w: 64, h: 56 };
  const clock = { x: lift.x + 21, y: 6, w: SIZES.clock[0], h: SIZES.clock[1] };
  const { slots, shown, pipe } = mail(8, 14, 116, floor, companies);
  const tree = put("tree", lift.x - 54, back + 2);

  // The portrait hangs behind the owner, between two wide windows.
  const [from, to] = [pipe.x + pipe.w + 12, tree.x - 8];
  const middle = Math.round((from + to) / 2);
  const portrait = { art: "portrait" as const, x: middle - 19, y: 10, w: 38, h: 44, z: 0 };
  room.things.push(portrait);
  const wall = { y: 12, h: Math.min(68, floor - 40) };
  const windows = [{ x: from, w: portrait.x - 14 - from }, { x: portrait.x + portrait.w + 14, w: to - portrait.x - portrait.w - 14 }].map(({ x, w }) => ({ x, w, ...wall }));
  const [left, right] = windows as [Box, Box];

  const deskY = Math.round(floor + 52 + spare * 0.3);
  const { desk, papers, owner, perch, pickup } = deskAt(room, middle, deskY);
  const rug = { x: desk.x - 26, y: desk.y + 14, w: desk.w + 52, h: Math.min(84, h - desk.y - 22) };
  const tank = put("fish_tank", left.x - 4, back + 2);
  const sofaBase = Math.round(floor + 84 + spare * 0.35);
  const sofa = put("meeting_sofa", w - 108, sofaBase, 18);
  put("floor_lamp", sofa.x - 20, sofaBase - 2, 8);
  const mirror = put("mirror", 14, floor + 74 + spare * 0.2);
  put("plant_flower", mirror.x + 38, mirror.z + 2, 8);
  const model = put("model", w - 60, h - 14);
  const cushion = put("cushion", 24, h - 16, 10);
  const bowls = put("bowls", cushion.x + 54, h - 12, 6);
  const yarn = put("yarn", desk.x + desk.w + 38, h - 22, 4);
  if (w > 540) put("bookshelf", right.x + right.w - 38, back + 2);
  if (christmas) {
    put("christmas", w - 112, h - 8);
    put("presents", w - 152, h - 6, 8);
  } else put("plant_tall", w - 92, h - 8, 8);
  return {
    w, h, floor, windows, rugs: [rug], lift, clock, slots, shown, pipe, desk, papers, owner, pickup, chute: { x: pipe.x + 8, y: floor + 24 },
    things: room.things, blocked: room.blocked,
    perches: [
      perch,
      on("tree-top", tree.x + 23, tree.y + 14, tree.z + 1, { x: tree.x + 23, y: tree.z + 8 }, "sit"),
      on("tree-low", tree.x + 30, tree.y + 45, tree.z + 2, { x: tree.x + 23, y: tree.z + 8 }, "sleep"),
      on("sofa", sofa.x + 58, sofa.z - 10, sofa.z + 1, { x: sofa.x + 58, y: sofa.z + 8 }, "sleep"),
      on("tank", tank.x + 40, tank.z + 16, tank.z + 16, { x: tank.x + 40, y: tank.z + 16 }, "sit"),
      on("cushion", cushion.x + 22, cushion.z - 6, cushion.z + 1, { x: cushion.x + 22, y: cushion.z - 18 }, "sleep"),
      on("sill", right.x + 22, right.y + right.h + 4, floor - 1, { x: right.x + 22, y: floor + 12 }, "sit", false),
      on("bowls", bowls.x + 15, h - 24, h - 24, { x: bowls.x + 15, y: h - 24 }, "sit"),
      on("yarn", yarn.x + 26, yarn.z + 2, yarn.z + 2, { x: yarn.x + 26, y: yarn.z + 2 }, "sit"),
      on("model", model.x - 14, model.z - 8, model.z - 8, { x: model.x - 14, y: model.z - 8 }, "sit", false),
    ],
  };
}

function tall(w: number, h: number, companies: number, christmas: boolean): SuiteLayout {
  const room = furnish();
  const { put } = room;
  const spare = h - TALL.h;
  const floor = Math.round(126 + spare * 0.06);
  const back = floor + 12;
  const row = (share: number) => Math.round(floor + share * (h - floor));
  const lift = { x: w - 68, y: floor - 53, w: 64, h: 56 };
  const { slots, shown, pipe } = mail(5, 12, 112, floor, companies);
  const clock = { x: pipe.x + pipe.w + 4, y: 14, w: SIZES.clock[0], h: SIZES.clock[1] };
  const window = { x: lift.x + 1, y: 12, w: 56, h: Math.max(38, lift.y - 24) };
  const middle = Math.round(w / 2);
  const { desk, papers, owner, perch, pickup } = deskAt(room, middle, row(0.32));
  const rug = { x: desk.x - 16, y: desk.y + 14, w: desk.w + 32, h: 58 };
  const tree = put("tree", w - 50, row(0.34));
  const mirror = put("mirror", 8, row(0.3));
  const tank = put("fish_tank", 8, row(0.66));
  const sofa = put("meeting_sofa", w - 88, row(0.7), 18);
  const model = put("model", w - 50, h - 10);
  const cushion = put("cushion", 12, h - 14, 10);
  const bowls = put("bowls", 64, h - 10, 6);
  if (christmas) put("christmas", w - 98, h - 6);
  else put("plant_tall", w - 80, h - 6, 8);
  return {
    w, h, floor, windows: [window], rugs: [rug], lift, clock, slots, shown, pipe, desk, papers, owner, pickup, chute: { x: pipe.x + 8, y: back + 14 },
    things: room.things, blocked: room.blocked,
    perches: [
      perch,
      on("tree-top", tree.x + 23, tree.y + 14, tree.z + 1, { x: tree.x + 23, y: tree.z + 8 }, "sit"),
      on("sofa", sofa.x + 54, sofa.z - 10, sofa.z + 1, { x: sofa.x + 54, y: sofa.z + 8 }, "sleep"),
      on("tank", tank.x + 40, tank.z + 16, tank.z + 16, { x: tank.x + 40, y: tank.z + 16 }, "sit"),
      on("cushion", cushion.x + 22, cushion.z - 6, cushion.z + 1, { x: cushion.x + 22, y: cushion.z - 18 }, "sleep"),
      on("bowls", bowls.x + 15, h - 24, h - 24, { x: bowls.x + 15, y: h - 24 }, "sit"),
      on("mirror", mirror.x + 14, mirror.z + 12, mirror.z + 12, { x: mirror.x + 14, y: mirror.z + 12 }, "sit"),
    ],
  };
}
