// Where everything in the office is, in the art's own pixels. The room always fills
// the window: there's a wide one for computers and a tall one for phones, and both
// stretch to the size they get. The viewer sits at their own desk, at the front.
import type { OfficeTheme } from "../../shared/theme.ts";
import type { Role } from "../../shared/types.ts";
import type { Pose } from "./art/art.ts";
import { fits, footprint, hang, onDesks, stand as standing, type Placed, type Room as Space, type Stretch } from "./place.ts";
import { propsOf } from "./props.ts";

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
export type Use = "board" | "lift" | "papers" | "computer" | "whiteboard" | "shelf" | "news" | "lights" | "clock" | "ideas";

/** Where somebody works, and where a colleague stands to talk. */
export interface Workplace {
  seat: Spot;
  visit: Spot;
}
/** InfoSec keeps watch by the lift instead, Muse has a beanbag, the Janitor a broom closet, and the Coach a flip chart. */
export type DeskRole = Exclude<Role, "infosec" | "muse" | "janitor" | "coach">;
export interface Desk extends Point, Workplace {
  /** Towards the viewer, or with the back to them and the screen in sight. */
  facing: "south" | "north";
}

export interface Layout {
  w: number;
  h: number;
  /** Where the wall ends and the floor starts. */
  floor: number;
  windows: Box[];
  rugs: Box[];
  things: Thing[];
  desks: Record<DeskRole, Desk>;
  /** InfoSec's, next to the lift. */
  post: Workplace;
  /** Muse's, next to the ideas board. */
  beanbag: Workplace;
  /** The Janitor's, next to the broom closet. */
  closet: Workplace;
  /** The Coach's, next to the flip chart. */
  flipchart: Workplace;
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
  /** What the company's theme brought. */
  props: Placed[];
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

const post = (w: number, floor: number): Workplace => ({ seat: stand("post", w - 14, floor + 10), visit: stand("post-visit", w - 44, floor + 12) });

/** Everywhere people go. */
export const spotsOf = ({ desks, post, beanbag, closet, flipchart, owner, whiteboard, breaks }: Pick<Layout, "desks" | "post" | "beanbag" | "closet" | "flipchart" | "owner" | "whiteboard" | "breaks">): Spot[] => [
  ...[...Object.values(desks), post, beanbag, closet, flipchart].flatMap(({ seat, visit }) => [seat, visit]), ...owner.visits, whiteboard, ...breaks,
];

const SIZES = {
  pantry: [128, 40], pantry_small: [80, 32], water_cooler: [16, 36], bookshelf: [32, 48], whiteboard: [56, 44],
  meeting_sofa: [80, 28], meeting_sofa_north: [80, 28], meeting_table: [44, 20], plant: [24, 28], plant_tall: [24, 40], plant_flower: [24, 24],
  tree: [39, 64], presents: [37, 19], cane: [13, 30], fish_tank: [56, 44], coat_rack: [20, 48], printer: [28, 32], vending_machine: [28, 52], floor_lamp: [16, 48],
  beanbag: [40, 26], easel: [28, 45], closet: [28, 50], flipchart: [24, 46],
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

/** Muse's beanbag, and behind it the board with their ideas. */
function beanbag({ put }: Room, x: number, base: number): Workplace {
  put("easel", x + 14, base - 58, 8, "ideas");
  put("beanbag", x, base);
  return {
    seat: { id: "muse-seat", walk: { x: x + 20, y: base + 4 }, at: { x: x + 20, y: base }, z: base + 1, pose: "seated" },
    visit: stand("muse-visit", x + 54, base),
  };
}

/** The broom closet against the wall, and the Janitor on its right. */
function closet({ put }: Room, x: number, floor: number): Workplace {
  put("closet", x, floor + 12);
  return { seat: stand("closet", x + 40, floor + 27), visit: stand("closet-visit", x + 12, floor + 26) };
}

/** The Coach and their flip chart, between two desks. */
function flipchart({ put }: Room, left: Desk, right: Desk, base: number): Workplace {
  const x = Math.round((left.x + 56 + right.x) / 2) - 25;
  put("flipchart", x + 26, base, 8);
  const seat = stand("flipchart", x + 12, base + 1);
  // Nobody brings them anything.
  return { seat, visit: seat };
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

/** Furniture that only fills a corner: drawing, left, base, and how deep it is. */
type Filler = [art: keyof typeof SIZES, x: number, base: number, deep: number];

interface Style {
  theme: OfficeTheme | null;
  christmas: boolean;
}
type Plan = Omit<Layout, "things" | "rugs" | "blocked" | "props" | "windows" | "post"> & { fillers: Filler[]; tree: [x: number, base: number]; view: Stretch; walls: Stretch[] };

function finish(it: Room, { fillers, tree, view, walls, ...plan }: Plan, { theme, christmas }: Style): Layout {
  const rest = { ...plan, post: post(plan.w, plan.floor) };
  const { w, h, floor, desks, owner, closet, flipchart } = rest;
  const { tray } = owner;
  const furniture = { things: it.things, rugs: it.rugs };
  const blocked = [...Object.values(desks).map(deskFloor), deskFloor({ ...owner, facing: "north" }), { x: tray.x, y: tray.y + 12, w: tray.w, h: tray.h - 12 }];
  if (christmas) {
    it.put("tree", ...tree, 8);
    it.put("presents", tree[0] + (tree[0] < 20 ? 22 : -30), tree[1] + (tree[0] < 20 ? 4 : 0), 6);
  }
  if (!theme) {
    for (const filler of fillers) it.put(...filler);
    return { ...furniture, ...rest, windows: windows(view.from, view.to, floor), props: [], blocked: [...it.blocked, ...blocked] };
  }
  const props = propsOf(theme, christmas);
  const at = (place: Placed["prop"]["place"]) => props.filter((prop) => prop.place === place);
  const wall = hang(walls, at("wall"), floor, christmas ? 13 : 8, [rest.lift, rest.lights, ...it.things.filter(({ z }) => z < floor + 20)]);
  const space: Space = {
    w, h, floor, owner,
    blocked: [...it.blocked, ...blocked],
    solid: [
      ...it.things, rest.board, rest.lift, rest.lights, tray, { x: owner.x, y: owner.y - 2, w: 56, h: 62 },
      ...[closet, flipchart].map(({ seat: { at } }) => ({ x: at.x - 12, y: at.y - 48, w: 28, h: 48 })),
      ...Object.values(desks).map(({ x, y, facing }) => (facing === "south" ? { x, y: y - 30, w: 56, h: 68 } : { x, y: y - 2, w: 56, h: 64 })),
    ],
    spots: spotsOf(rest),
  };
  const floorProps = standing(space, at("floor"));
  for (const filler of christmas ? [...fillers, ...canes(w, h)] : fillers) {
    const [art, x, base, deep] = filler;
    const [wide, high] = SIZES[art];
    const box = { x, y: base - high, w: wide, h: high };
    if (!fits(space, box)) continue;
    it.put(art, x, base, deep);
    space.solid.push(box);
    space.blocked.push(footprint(box));
  }
  return { ...furniture, ...rest, windows: wall.windows, props: [...wall.placed, ...floorProps, ...onDesks(desks, at("desk"))], blocked: space.blocked };
}

/** Candy canes, where there's still a corner for them. */
const canes = (w: number, h: number): Filler[] => [["cane", w - 18, h - 8, 4], ["cane", 5, h - 8, 4]];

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

export function arrange(width: number, height: number, christmas = false, theme: OfficeTheme | null = null): Layout {
  const style = { christmas, theme };
  return isWide(width, height) ? wide(Math.max(WIDE.w, width), Math.max(WIDE.h, height), style) : tall(Math.max(TALL.w, width), Math.max(TALL.h, height), style);
}

function wide(w: number, h: number, style: Style): Layout {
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
  const brooms = lift.x - 56;
  put("whiteboard", brooms - 61, floor + 14, 10, "whiteboard");
  const from = kitchen + 64, to = brooms - 69;
  const boardW = Math.min(150, to - from);
  const board = { x: Math.round((from + to - boardW) / 2), y: 12, w: boardW, h: floor - 32 };

  // The lounge on the left, the desks in the middle, yours at the front.
  const couches = lounge(it, 16, Math.round(floor + 46 + spare * 0.3), true);
  const start = 124;
  const row = (count: number) => {
    const pitch = Math.min(150, (w - 8 - start) / count);
    return { pitch, column: (i: number) => Math.round(start + (w - 8 - start - pitch * count) / 2 + i * pitch + (pitch - 56) / 2 + 6) };
  };
  const { pitch, column } = row(4), { column: inFront } = row(3);
  const back = Math.round(floor + 46 + spare * 0.2), front = Math.round(back + 74 + spare * 0.36);
  const desks: Layout["desks"] = {
    pm: desk("pm", column(0), back, "south"),
    architect: desk("architect", column(1), back, "south"),
    qa: desk("qa", column(2), back, "south"),
    reviewer: desk("reviewer", column(3), back, "south"),
    senior_dev: desk("senior_dev", inFront(0), front, "north"),
    // Visitors stand behind the desk, to leave the space next to it free.
    junior_dev: { ...desk("junior_dev", inFront(1), front, "north"), visit: stand("junior_dev-visit", inFront(1) + 28, front - 3) },
    // In the corner, so visitors come from the other side.
    uiux: { ...desk("uiux", 2, h - 40, "south"), visit: stand("uiux-visit", 74, h - 22) },
  };
  const yours = owner(Math.min(inFront(2) - 12, w - 100), front + 10);
  rugs.push({ x: yours.x - 46, y: yours.y + 20, w: 112, h: Math.min(48, h - yours.y - 22) });
  const fillers: Filler[] = [["plant_flower", 2, floor + 42, 8]];
  if (!style.christmas && inFront(0) > 200) fillers.push(["printer", 136, h - 12, 10]);
  if (column(3) + 58 < w - 28) fillers.push(["plant_tall", w - 28, floor + 52, 8]);
  if (pitch > 130) fillers.push(["fish_tank", column(1) + 72, back + 34, 14]);

  return finish(it, {
    w, h, floor, lift, lights, board, desks, owner: yours, fillers, beanbag: beanbag(it, 90, h - 8), closet: closet(it, brooms, floor), flipchart: flipchart(it, desks.senior_dev, desks.junior_dev, front + 10),
    tree: [w - 39, h - 2],
    view: { from: 10, to: brooms, windows: true },
    walls: [{ from: 6, to: board.x - 6, windows: true }, { from: board.x + board.w + 6, to: brooms - 4, windows: true }, { from: lift.x - 8, to: w - 36, windows: false }],
    whiteboard: stand("whiteboard", brooms - 71, floor + 22, "walking_back"),
    clock: { x: style.theme ? w - 33 : w - 58, y: 6, w: 28, h: 28 },
    breaks: [
      ...couches,
      stand("coffee-1", big ? 62 : 36, floor + 24, "holding_coffee"),
      stand("coffee-2", big ? 98 : 68, floor + 27, "holding_coffee"),
      stand("cooler", kitchen + 6, floor + 24, "walking_back"),
      stand("window", from + 8, floor + 12, "walking_back"),
    ],
  }, style);
}

function tall(w: number, h: number, style: Style): Layout {
  const it = room(), { put, rugs } = it;
  const spare = h - TALL.h;
  const floor = Math.round(92 + spare * 0.12);
  const column = (i: number) => Math.round((w / 2) * i + (w / 2 - 56) / 2 + 8);

  put("pantry_small", 4, floor + 10, 12);
  const lift = { x: w - 68, y: floor - 53, w: 64, h: 56 };
  const lights = { x: lift.x - 12, y: floor - 36, w: 8, h: 12 };
  // With a theme it makes room for a window and something on the wall.
  const boardW = Math.min(style.theme ? 110 : 118, lift.x - 26);
  const board = { x: style.theme ? 7 : Math.round((lift.x - 16 - boardW) / 2 + 4), y: 8, w: boardW, h: Math.min(46, floor - 52) };

  const first = Math.round(floor + 46 + spare * 0.15), second = Math.round(first + 66 + spare * 0.2), third = Math.round(second + 88 + spare * 0.25);
  const fourth = Math.round(third + 58 + spare * 0.15);
  const desks: Layout["desks"] = {
    pm: desk("pm", column(0), first, "south"),
    architect: desk("architect", column(1), first, "south"),
    senior_dev: desk("senior_dev", column(0), second, "north"),
    // Visitors stand on the right, to leave the middle of the room free.
    junior_dev: { ...desk("junior_dev", column(1), second, "north"), visit: stand("junior_dev-visit", column(1) + 69, second + 46) },
    qa: desk("qa", column(0) - 6, third, "south"),
    reviewer: desk("reviewer", column(1), third, "south"),
    uiux: desk("uiux", column(0) - 6, fourth, "south"),
  };
  put("bookshelf", column(0) + 62, first + 31, 12, "shelf");
  const couches = lounge(it, w - 94, fourth, false);
  const yours = owner(Math.round(w / 2) - 22, h - 60);
  rugs.push({ x: yours.x - 48, y: yours.y + 20, w: 114, h: 38 });
  put("whiteboard", w - 58, h - 10, 10, "whiteboard");

  return finish(it, {
    w, h, floor, lift, lights, board, desks, owner: yours, beanbag: beanbag(it, column(0) + 53, third + 92), closet: closet(it, 88, floor), flipchart: flipchart(it, desks.senior_dev, desks.junior_dev, second + 12),
    fillers: style.christmas ? [] : [["plant_tall", 2, h - 8, 8]],
    tree: [0, h - 8],
    view: { from: 120, to: lift.x - 14, windows: true },
    walls: [{ from: board.x + board.w + 6, to: lift.x - 8, windows: true }, { from: lift.x - 4, to: w - 34, windows: false }],
    whiteboard: stand("whiteboard", w - 66, h - 14, "walking_back"),
    clock: { x: style.theme ? w - 32 : w - 50, y: 6, w: 28, h: 28 },
    breaks: [...couches, stand("coffee-1", 34, floor + 24, "holding_coffee"), stand("coffee-2", 66, floor + 27, "holding_coffee"), stand("window", lift.x - 22, floor + 14, "walking_back")],
  }, style);
}
