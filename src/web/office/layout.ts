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
export type Use = "board" | "lift" | "papers" | "computer" | "shelf" | "news" | "lights" | "clock";

/** Where somebody works, and where a colleague stands to talk. */
export interface Workplace {
  seat: Spot;
  visit: Spot;
}
/** Every desk is named after who it's for. There are two developers, and the Janitor has a broom closet instead. */
export type DeskId = Exclude<Role, "janitor"> | "second_dev";
/** Where somebody belongs. */
export type PlaceId = DeskId | "closet";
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
  desks: Record<DeskId, Desk>;
  /** The Janitor's, next to the broom closet. */
  closet: Workplace;
  /** The owner's own desk, the tray next to it, and where people wait for them. */
  owner: Point & { tray: Box; visits: Spot[] };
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

/** `gap` is what's free on its left, where a colleague stands to talk. */
function desk(id: DeskId, x: number, y: number, facing: Desk["facing"], gap = 36): Desk {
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
        visit: stand(`${id}-visit`, Math.max(12, x - Math.min(17, Math.floor(gap / 2))), y + 46),
      };
}

export const workplaceOf = ({ desks, closet }: Pick<Layout, "desks" | "closet">, place: PlaceId): Workplace => (place === "closet" ? closet : desks[place]);

/** Everywhere people go. */
export const spotsOf = ({ desks, closet, owner, breaks }: Pick<Layout, "desks" | "closet" | "owner" | "breaks">): Spot[] => [
  ...[...Object.values(desks), closet].flatMap(({ seat, visit }) => [seat, visit]), ...owner.visits, ...breaks,
];

const SIZES = {
  pantry: [128, 40], pantry_small: [80, 32], water_cooler: [16, 36], bookshelf: [32, 48],
  meeting_sofa: [80, 28], meeting_sofa_north: [80, 28], meeting_table: [44, 20], plant: [24, 28], plant_tall: [24, 40], plant_flower: [24, 24],
  tree: [39, 64], presents: [37, 19], cane: [13, 30], fish_tank: [56, 44], coat_rack: [20, 48], printer: [28, 32], vending_machine: [28, 52], floor_lamp: [16, 48],
  closet: [28, 50],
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

/** The broom closet against the wall, and the Janitor on its right. */
function closet({ put }: Room, x: number, floor: number): Workplace {
  put("closet", x, floor + 12);
  return { seat: stand("closet", x + 40, floor + 27), visit: stand("closet-visit", x + 12, floor + 26) };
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
type Plan = Omit<Layout, "things" | "rugs" | "blocked" | "props" | "windows"> & { fillers: Filler[]; tree: [x: number, base: number]; presents: [x: number, base: number]; view: Stretch; walls: Stretch[] };

function finish(it: Room, { fillers, tree, presents, view, walls, ...rest }: Plan, { theme, christmas }: Style): Layout {
  const { w, h, floor, desks, owner, closet } = rest;
  const { tray } = owner;
  const furniture = { things: it.things, rugs: it.rugs };
  const blocked = [...Object.values(desks).map(deskFloor), deskFloor({ ...owner, facing: "north" }), { x: tray.x, y: tray.y + 12, w: tray.w, h: tray.h - 12 }];
  if (christmas) {
    it.put("tree", ...tree, 8);
    it.put("presents", ...presents, 6);
  }
  if (!theme) {
    for (const filler of fillers) it.put(...filler);
    return { ...furniture, ...rest, windows: windows(view.from, view.to, floor), props: [], blocked: [...it.blocked, ...blocked] };
  }
  const props = propsOf(theme, christmas);
  const at = (place: Placed["prop"]["place"]) => props.filter((prop) => prop.place === place);
  const wall = hang(walls, at("wall"), floor, christmas ? 13 : 8, [rest.lift, rest.lights, ...it.things.filter(({ z }) => z < floor + 20)]);
  const space: Space = {
    w, h, floor, owner, rugs: it.rugs,
    blocked: [...it.blocked, ...blocked],
    solid: [
      ...it.things, rest.board, rest.lift, rest.lights, tray, { x: owner.x, y: owner.y - 2, w: 56, h: 62 },
      { x: closet.seat.at.x - 12, y: closet.seat.at.y - 48, w: 28, h: 48 },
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

export const WIDE = { w: 480, h: 270 };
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

/** Those who do the same kind of work, side by side on a rug between `from` and `to`. */
function row<Id extends DeskId>({ rugs }: Room, from: number, to: number, y: number, facing: Desk["facing"], ids: Id[]) {
  const gap = Math.min(36, Math.floor((to - from - ids.length * 56) / (ids.length - 1)));
  const w = ids.length * 56 + (ids.length - 1) * gap;
  const x = Math.round((from + to - w) / 2);
  rugs.push({ x: x - 8, w: w + 16, ...(facing === "south" ? { y: y + 12, h: 36 } : { y: y + 20, h: 44 }) });
  return Object.fromEntries(ids.map((id, i) => [id, desk(id, x + i * (56 + gap), y, facing, gap)])) as Record<Id, Desk>;
}
const BUILDERS = ["senior_dev", "second_dev", "uiux"] as const satisfies DeskId[];
const CHECKERS = ["qa", "reviewer"] as const satisfies DeskId[];
/** The builders with just enough room between them for whoever comes to talk. */
const LEAST = 3 * 56 + 2 * 24;

function wide(w: number, h: number, style: Style): Layout {
  const it = room(), { put, rugs } = it;
  const spare = h - WIDE.h;
  const floor = Math.round(88 + spare * 0.22);
  const big = w >= 560;

  // Along the wall, from the kitchen to the lift.
  put(big ? "pantry" : "pantry_small", 6, floor + 12, 14);
  const kitchen = big ? 138 : 90;
  put("water_cooler", kitchen, floor + 12);
  put("bookshelf", kitchen + 24, floor + 12, 12, "shelf");
  const lift = { x: w - 76, y: floor - 53, w: 64, h: 56 };
  const lights = { x: lift.x - 14, y: floor - 36, w: 8, h: 12 };
  const brooms = lift.x - 56;
  const from = kitchen + 64, to = brooms - 8;
  const boardW = Math.min(150, to - from);
  const board = { x: Math.round((from + to - boardW) / 2), y: 12, w: boardW, h: floor - 32 };

  const roomy = w >= 600;
  // The lounge on the left. Then the way a card goes: the PM by the board, those who build in front
  // of them, those who check on the other side, and you in front of those.
  const couches = lounge(it, roomy ? 16 : 10, Math.round(floor + 36 + spare * 0.3), true);
  // The Janitor is next to the Code Reviewer's head, or between the two heads. Never behind one.
  const right = roomy ? brooms - 40 : w - 84;
  const start = roomy ? 108 : 102;
  // Whoever waits for you doesn't stand in front of the builders.
  const yoursAt = Math.max(right - 28, start + LEAST + 64);
  const builders = [start, yoursAt - 64] as const;
  const back = Math.round(floor + 42 + spare * 0.2), front = Math.round(back + 70 + spare * 0.36);
  const pm = Math.round((builders[0] + builders[1]) / 2) - 28;
  rugs.push({ x: pm - 10, y: back + 12, w: 76, h: 36 });
  const desks: Layout["desks"] = {
    pm: desk("pm", pm, back, "south"),
    ...row(it, ...builders, front, "north", [...BUILDERS]),
    ...row(it, right - 74, right + 74, back, "south", [...CHECKERS]),
  };
  const yours = owner(yoursAt, front + 2);
  rugs.push({ x: yours.x - 46, y: yours.y + 20, w: 112, h: Math.min(48, h - yours.y - 22) });
  const fillers: Filler[] = [["plant_flower", 2, floor + 42, 8]];
  const between = [pm + 66, desks.qa.x - 10] as const;
  if (between[1] - between[0] > 52) fillers.push(["printer", Math.round((between[0] + between[1]) / 2) - 14, back + 34, 10]);
  if (roomy) fillers.push(["fish_tank", w - 66, h - 12, 14], ["plant_tall", w - 28, floor + 52, 8]);

  return finish(it, {
    w, h, floor, lift, lights, board, desks, owner: yours, fillers, closet: closet(it, brooms, floor),
    tree: [w - 39, h - 2],
    // Next to the tree, or in the other corner if your chair is there.
    presents: w < 500 ? [8, h - 6] : [w - 69, h - 2],
    view: { from: 10, to: brooms, windows: true },
    walls: [{ from: 6, to: board.x - 6, windows: true }, { from: board.x + board.w + 6, to: brooms - 4, windows: true }, { from: lift.x - 8, to: w - 36, windows: false }],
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

  put("pantry_small", 4, floor + 10, 12);
  const lift = { x: w - 68, y: floor - 53, w: 64, h: 56 };
  const lights = { x: lift.x - 12, y: floor - 36, w: 8, h: 12 };
  // With a theme it makes room for a window and something on the wall.
  const boardW = Math.min(style.theme ? 110 : 118, lift.x - 26);
  const board = { x: style.theme ? 7 : Math.round((lift.x - 16 - boardW) / 2 + 4), y: 8, w: boardW, h: Math.min(46, floor - 52) };

  // From top to bottom the way a card goes: the PM, those who build, those who check, and you.
  const first = Math.round(floor + 46 + spare * 0.16), second = Math.round(first + 72 + spare * 0.26), third = Math.round(second + 96 + spare * 0.27);
  const pm = Math.round(w / 4) - 24;
  rugs.push({ x: pm - 10, y: first + 12, w: 76, h: 36 });
  const desks: Layout["desks"] = {
    pm: desk("pm", pm, first, "south"),
    // A little more room on the left, where somebody may stand.
    ...row(it, 24, w - 10, second, "north", [...BUILDERS]),
    ...row(it, w / 2 - 74, w / 2 + 74, third, "south", [...CHECKERS]),
  };
  const couches = lounge(it, w - 94, first - 16, false);
  const yours = owner(Math.round(w / 2) - 22, h - 60);
  rugs.push({ x: yours.x - 48, y: yours.y + 20, w: 114, h: 38 });
  put("bookshelf", w - 38, h - 12, 12, "shelf");

  return finish(it, {
    w, h, floor, lift, lights, board, desks, owner: yours, closet: closet(it, 88, floor),
    fillers: style.christmas ? [] : [["plant_tall", 2, h - 8, 8]],
    tree: [0, h - 8],
    presents: [22, h - 4],
    view: { from: 120, to: lift.x - 14, windows: true },
    walls: [{ from: board.x + board.w + 6, to: lift.x - 8, windows: true }, { from: lift.x - 4, to: w - 34, windows: false }],
    clock: { x: style.theme ? w - 32 : w - 50, y: 6, w: 28, h: 28 },
    breaks: [...couches, stand("coffee-1", 34, floor + 24, "holding_coffee"), stand("coffee-2", 66, floor + 27, "holding_coffee"), stand("window", lift.x - 22, floor + 14, "walking_back")],
  }, style);
}
