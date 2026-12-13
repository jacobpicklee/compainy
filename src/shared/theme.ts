// How a company's office looks. It's made for what the company works on: a guild hall for
// a role-playing game, a greenhouse for a plant app. The server checks every theme
// (server/theme.ts), so the website can trust it.

/** "#rrggbb" */
export type Colour = string;

export const WALLS = ["plain", "panels", "planks", "bricks", "stone", "stripes", "tiles"] as const;
export const FLOORS = ["planks", "stone", "tiles", "carpet", "grass", "metal"] as const;
export const OUTSIDES = ["city", "forest", "mountains", "sea", "desert", "space"] as const;
export const PLACES = ["wall", "floor", "desk", "front"] as const;

/** A drawing of something that belongs to the project, in the art's own pixels. */
export interface OfficeProp {
  /** What it is, in a few words. Shown when the pointer is on it, and read aloud. */
  name: string;
  /**
   * - wall: hangs on the wall, at most 40 by 32
   * - floor: stands on the floor, at most 40 by 56
   * - desk: stands on somebody's desk, at most 14 by 16
   * - front: hangs on the front of the building next to the company's name, at most 28 by 16
   */
  place: (typeof PLACES)[number];
  /** One character per colour. "." is always see-through. */
  palette: Record<string, Colour>;
  /** One to four pictures of the same size, shown in turn. Each is a list of rows of characters. */
  frames: string[][];
}

export interface OfficeTheme {
  /** What the office is, in one short line, such as "An adventurers' guild in a maple forest". */
  idea: string;
  colours: {
    wall: Colour;
    floor: Colour;
    rug: Colour;
    rugEdge: Colour;
    /** Desks, shelves and tables. */
    wood: Colour;
    /** Couches. */
    cloth: Colour;
    /** The company's name on the front of the building. */
    sign: Colour;
  };
  wall: (typeof WALLS)[number];
  floor: (typeof FLOORS)[number];
  /** What's behind the windows. */
  outside: (typeof OUTSIDES)[number];
  /** One to three animals that walk around. */
  pets: { kind: "cat" | "dog"; name: string; coat: Colour }[];
  /** Three to eight, of which at least one for the wall and one for the floor. */
  props: OfficeProp[];
  /**
   * Up to four more that are only there at Christmas, next to the tree and the lights every office gets.
   * One with the same name and place as one of the others is that thing dressed up, and replaces it.
   */
  christmas: OfficeProp[];
}

export const PROP_SIZES: Record<OfficeProp["place"], readonly [w: number, h: number]> = {
  wall: [40, 32], floor: [40, 56], desk: [14, 16], front: [28, 16],
};

/** When the building is decorated for Christmas. */
export type ChristmasSetting = "auto" | "on" | "off";

/** From the first of December until Epiphany, unless the owner decides otherwise. */
export function isChristmas(setting: ChristmasSetting, now: Date): boolean {
  if (setting !== "auto") return setting === "on";
  return now.getMonth() === 11 || (now.getMonth() === 0 && now.getDate() <= 6);
}
