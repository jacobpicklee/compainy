// Where everything in the office is, in the art's own pixels. The room always fills
// the window: there's a wide one for computers and a tall one for phones, and both
// stretch to the size they get. The viewer sits at their own desk, at the front.
import type { Role } from "../../shared/types.ts";
import type { Pose } from "./art/art.ts";

export interface Point {
  x: number;
  y: number;
}
export interface Box extends Point {
  w: number;
  h: number;
}

/** Somewhere a person can be: where they walk to, and how they are drawn once there. */
export interface Spot {
  id: string;
  /** Where their feet end up, on free floor. */
  walk: Point;
  /** Where they are drawn, when that's elsewhere, such as on a chair. */
  at: Point;
  /** What stands lower on the screen is drawn over what stands higher. */
  z: number;
  pose: Pose;
}

export interface Thing extends Box {
  art: string;
  z: number;
  /** Something to click on. */
  use?: Use;
}
export type Use = "board" | "lift" | "papers" | "computer" | "whiteboard" | "shelf" | "news" | "lights" | "clock";

export interface Desk extends Point {
  /** Towards the viewer, or with the back to them and the screen in sight. */
  facing: "south" | "north";
  seat: Spot;
  /** Where a colleague stands to talk. */
  visit: Spot;
}

export interface Layout {
  w: number;
  h: number;
  /** Where the wall ends and the floor starts. */
  floor: number;
  windows: Box[];
  rugs: Box[];
  things: Thing[];
  desks: Record<Role, Desk>;
  /** The owner's own desk, the tray next to it, and where people wait for them. */
  owner: Point & { tray: Box; visits: Spot[] };
  /** Where the Architect stands to think. */
  whiteboard: Spot;
  /** Where people go when there's nothing to do. */
  breaks: Spot[];
  board: Box;
  lift: Box;
  /** The light switch. */
  lights: Box;
  clock: Box;
  /** Where the floor isn't free. */
  blocked: Box[];
}

const stand = (id: string, x: number, y: number, pose: Pose = "standing"): Spot => ({ id, walk: { x, y }, at: { x, y }, z: y, pose });

function desk(id: string, x: number, y: number, facing: Desk["facing"]): Desk {
  const middle = x + 28;
  return facing === "south"
    ? {
        x, y, facing,
        seat: { id: `${id}-seat`, walk: { x: middle, y: y + 3 }, at: { x: middle, y: y + 15 }, z: y + 12, pose: "seated" },
        visit: stand(`${id}-visit`, x - 15, y + 34),
      }
    : {
        x, y, facing,
        seat: { id: `${id}-seat`, walk: { x: middle, y: y + 58 }, at: { x: middle, y: y + 53 }, z: y + 46, pose: "seated_back" },
        visit: stand(`${id}-visit`, x - 17, y + 46),
      };
}

const SIZES = {
  pantry: [128, 40], pantry_small: [80, 32], water_cooler: [16, 36], bookshelf: [32, 48], whiteboard: [56, 44], filing_cabinet: [16, 24],
  meeting_sofa: [80, 28], meeting_sofa_north: [80, 28], meeting_table: [44, 20], plant: [24, 28], plant_tall: [24, 40], plant_flower: [24, 24],
  christmas_tree: [24, 40], presents: [20, 16], fish_tank: [56, 44], coat_rack: [20, 48], printer: [28, 32], vending_machine: [28, 52], floor_lamp: [16, 48],
} as const;

/** Furniture so far, and the floor it takes up. */
function room() {
  const things: Thing[] = [], blocked: Box[] = [], rugs: Box[] = [];
  /** Puts a drawing down with its feet at `base`. It takes up the lowest `deep` rows. */
  const put = (art: keyof typeof SIZES, x: number, base: number, deep = 12, use?: Use) => {
    const [w, h] = SIZES[art];
    things.push({ art, x, y: base - h, w, h, z: base, use });
    if (deep) blocked.push({ x, y: base - deep, w, h: deep });
  };
  return { things, blocked, rugs, put };
}
type Room = ReturnType<typeof room>;

/** A couch, a low table with the news on it, and a second couch if there's room. */
function lounge({ put, rugs }: Room, x: number, y: number, second: boolean): Spot[] {
  rugs.push({ x: x - 7, y: y + 12, w: 94, h: second ? 78 : 56 });
  put("meeting_sofa", x, y + 28, 18);
  put("meeting_table", x + 18, y + 62, 10, "news");
  const south = (n: number, dx: number): Spot => ({ id: `couch-${n}`, walk: { x: x + dx, y: y + 34 }, at: { x: x + dx, y: y + 25 }, z: y + 29, pose: "seated" });
  if (!second) return [south(1, 20), south(2, 59)];
  put("meeting_sofa_north", x, y + 102, 16);
  const north = (n: number, dx: number): Spot => ({ id: `couch-${n}`, walk: { x: x + dx, y: y + 78 }, at: { x: x + dx, y: y + 92 }, z: y + 101, pose: "back_couch" });
  return [south(1, 20), south(2, 59), north(3, 22), north(4, 58)];
}

function owner(x: number, y: number): Layout["owner"] {
  return {
    x, y,
    tray: { x: x - 40, y: y + 16, w: 34, h: 28 },
    visits: [stand("owner-1", x - 20, y + 8), stand("owner-2", x + 74, y + 12), stand("owner-3", x - 52, y + 12)],
  };
}

/** Windows between the wall's pillars. */
function windows(from: number, to: number, floor: number): Box[] {
  const count = Math.max(1, Math.round((to - from) / 84));
  const step = (to - from) / count;
  return Array.from({ length: count }, (_, i) => {
    const x = Math.round(from + i * step);
    return { x, y: 10, w: Math.round(from + (i + 1) * step) - x - 8, h: floor - 26 };
  });
}

const deskFloor = ({ x, y, facing }: Pick<Desk, "x" | "y" | "facing">): Box =>
  facing === "south" ? { x, y: y + 14, w: 56, h: 22 } : { x, y: y + 20, w: 56, h: 24 };

function finish(room: Room, rest: Omit<Layout, "things" | "rugs" | "blocked">): Layout {
  const { tray } = rest.owner;
  return {
    ...room, ...rest,
    blocked: [...room.blocked, ...Object.values(rest.desks).map(deskFloor), deskFloor({ ...rest.owner, facing: "north" }), { x: tray.x, y: tray.y + 12, w: tray.w, h: tray.h - 12 }],
  };
}

export const WIDE = { w: 470, h: 290 };
export const TALL = { w: 250, h: 470 };

const fit = (width: number, height: number, room: typeof WIDE) => Math.min(width / room.w, height / room.h);
const isWide = (width: number, height: number) => fit(width, height, WIDE) >= fit(width, height, TALL);

/** Rounds a scale down to one where every pixel of the art is equally large, or nearly if that wastes too much room. */
export function crisp(scale: number, density: number): number {
  const exact = scale * density;
  const whole = Math.max(1, Math.floor(exact));
  return (exact - whole >= 0.5 && whole < 2 ? whole + 0.5 : whole) / density;
}

/** The size of one of the art's pixels that fills a window best, in CSS pixels. */
export const scaleFor = (width: number, height: number, density: number) => crisp(fit(width, height, isWide(width, height) ? WIDE : TALL), density);

export function arrange(width: number, height: number, christmas = false): Layout {
  return isWide(width, height) ? wide(Math.max(WIDE.w, width), Math.max(WIDE.h, height), christmas) : tall(Math.max(TALL.w, width), Math.max(TALL.h, height), christmas);
}

function wide(w: number, h: number, christmas: boolean): Layout {
  const it = room(), { put, rugs } = it;
  const spare = h - WIDE.h;
  const floor = Math.round(92 + spare * 0.22);
  const big = w >= 560;

  // Along the wall, from the kitchen to the lift.
  put(big ? "pantry" : "pantry_small", 6, floor + 12, 14);
  const kitchen = big ? 138 : 90;
  put("water_cooler", kitchen, floor + 12);
  put("bookshelf", kitchen + 24, floor + 12, 12, "shelf");
  const lift = { x: w - 76, y: floor - 53, w: 64, h: 56 };
  const lights = { x: lift.x - 14, y: floor - 36, w: 8, h: 12 };
  put("whiteboard", lift.x - 78, floor + 14, 10, "whiteboard");
  const from = kitchen + 64, to = lift.x - 86;
  const boardW = Math.min(150, to - from);
  const board = { x: Math.round((from + to - boardW) / 2), y: 12, w: boardW, h: floor - 32 };

  // The lounge on the left, the desks in the middle, yours at the front.
  const couches = lounge(it, 16, Math.round(floor + 46 + spare * 0.3), true);
  const start = 124, pitch = Math.min(150, (w - 8 - start) / 3);
  const column = (i: number) => Math.round(start + (w - 8 - start - pitch * 3) / 2 + i * pitch + (pitch - 56) / 2 + 6);
  const back = Math.round(floor + 46 + spare * 0.2), front = Math.round(back + 74 + spare * 0.36);
  const desks: Layout["desks"] = {
    pm: desk("pm", column(0), back, "south"),
    architect: desk("architect", column(1), back, "south"),
    qa: desk("qa", column(2), back, "south"),
    senior_dev: desk("senior_dev", column(0), front, "north"),
    junior_dev: desk("junior_dev", column(1), front, "north"),
  };
  const yours = owner(Math.min(column(2) - 12, w - 100), front + 10);
  rugs.push({ x: yours.x - 46, y: yours.y + 20, w: 112, h: Math.min(48, h - yours.y - 22) });
  put(christmas ? "christmas_tree" : "plant_tall", w - 28, floor + 52, 8);
  if (christmas) put("presents", w - 46, floor + 56, 6);
  put("plant_flower", 2, floor + 42, 8);
  put("filing_cabinet", 8, h - 14, 8);
  put("printer", 28, h - 12, 10);
  put("plant_tall", 60, h - 12, 8);
  if (pitch > 130) put("fish_tank", column(1) + 72, back + 34, 14);

  return finish(it, {
    w, h, floor, lift, lights, board, desks, owner: yours,
    windows: windows(10, lift.x - 16, floor),
    whiteboard: stand("whiteboard", lift.x - 88, floor + 22, "walking_back"),
    clock: { x: w - 58, y: 6, w: 28, h: 28 },
    breaks: [
      ...couches,
      stand("coffee-1", big ? 62 : 36, floor + 24, "holding_coffee"),
      stand("coffee-2", big ? 98 : 68, floor + 27, "holding_coffee"),
      stand("cooler", kitchen + 6, floor + 24, "walking_back"),
      stand("window", from + 8, floor + 12, "walking_back"),
    ],
  });
}

function tall(w: number, h: number, christmas: boolean): Layout {
  const it = room(), { put, rugs } = it;
  const spare = h - TALL.h;
  const floor = Math.round(92 + spare * 0.12);
  const column = (i: number) => Math.round((w / 2) * i + (w / 2 - 56) / 2 + 8);

  put("pantry_small", 4, floor + 10, 12);
  const lift = { x: w - 68, y: floor - 53, w: 64, h: 56 };
  const lights = { x: lift.x - 12, y: floor - 36, w: 8, h: 12 };
  const boardW = Math.min(118, lift.x - 26);
  const board = { x: Math.round((lift.x - 16 - boardW) / 2 + 4), y: 8, w: boardW, h: 46 };
  put("bookshelf", 88, floor + 10, 12, "shelf");

  const first = Math.round(floor + 46 + spare * 0.15), second = Math.round(first + 66 + spare * 0.2), third = Math.round(second + 88 + spare * 0.25);
  const desks: Layout["desks"] = {
    pm: desk("pm", column(0), first, "south"),
    architect: desk("architect", column(1), first, "south"),
    senior_dev: desk("senior_dev", column(0), second, "north"),
    junior_dev: desk("junior_dev", column(1), second, "north"),
    qa: desk("qa", column(0) - 6, third, "south"),
  };
  const couches = lounge(it, w - 94, third - 8, false);
  const yours = owner(Math.round(w / 2) - 22, h - 60);
  rugs.push({ x: yours.x - 48, y: yours.y + 20, w: 114, h: 38 });
  put("whiteboard", w - 58, h - 10, 10, "whiteboard");
  put(christmas ? "christmas_tree" : "plant_tall", 2, h - 8, 8);

  return finish(it, {
    w, h, floor, lift, lights, board, desks, owner: yours,
    windows: windows(8, lift.x - 14, floor),
    whiteboard: stand("whiteboard", w - 66, h - 14, "walking_back"),
    clock: { x: w - 50, y: 6, w: 28, h: 28 },
    breaks: [...couches, stand("coffee-1", 34, floor + 24, "holding_coffee"), stand("coffee-2", 66, floor + 27, "holding_coffee"), stand("window", 134, floor + 14, "walking_back")],
  });
}
