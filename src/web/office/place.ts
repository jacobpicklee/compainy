// Finds room for what a theme brings: on the wall between the windows, and on the floor
// where it's in nobody's way. What doesn't fit stays out, the last ones first.
import type { OfficeProp } from "../../shared/theme.ts";
import type { Box, DeskId, Layout, Point, Spot } from "./layout.ts";
import { Floor } from "./path.ts";
import { cut } from "./props.ts";

export interface Placed extends Box {
  prop: OfficeProp;
  /** Like people and furniture: what stands lower is drawn over what stands higher. */
  z: number;
  /** Whose desk it's on. */
  desk?: DeskId;
}

export const overlap = (a: Box, b: Box, gap = 0) => a.x < b.x + b.w + gap && b.x < a.x + a.w + gap && a.y < b.y + b.h + gap && b.y < a.y + a.h + gap;

/** Part of the wall with nothing on it yet. */
export interface Stretch {
  from: number;
  to: number;
  /** Whether a window would look right here. */
  windows: boolean;
}

const WINDOW = 36;
const GAP = 8;

/** Hangs things on the wall, and puts windows in what's left. `below` is furniture that stands against it. */
export function hang(stretches: Stretch[], props: OfficeProp[], floor: number, top: number, below: Box[]): { windows: Box[]; placed: Placed[] } {
  const on = stretches.map(() => [] as OfficeProp[]);
  const used = (i: number) => on[i]!.reduce((sum, prop) => sum + cut(prop).w + GAP, 0);
  const left = (i: number) => stretches[i]!.to - stretches[i]!.from - used(i);
  // There's always somewhere to look out.
  const view = stretches.reduce((best, { windows }, i) => (windows && (best < 0 || left(i) > left(best)) ? i : best), -1);
  for (const prop of props) {
    const { w, h } = cut(prop);
    if (!w || top + h > floor - 30) continue;
    const [best] = stretches
      .flatMap((stretch, i) => {
        const after = left(i) - w - (i === view ? WINDOW + 2 * GAP : 0);
        const lowest = Math.min(floor - 8, ...below.filter(({ x, w }) => x < stretch.to && x + w > stretch.from).map(({ y }) => y - 2));
        return after >= 0 && top + h <= lowest ? [{ i, worth: Math.min(after, 60) - on[i]!.length * 50 - (stretch.windows ? 0 : 20) }] : [];
      })
      .sort((a, b) => b.worth - a.worth);
    if (best) on[best.i]!.push(prop);
  }
  const windows: Box[] = [], placed: Placed[] = [];
  stretches.forEach((stretch, i) => {
    const free = left(i);
    const some = on[i]!;
    const count = stretch.windows && free >= WINDOW + GAP - 4 ? Math.max(1, Math.min(some.length + 1, Math.round(free / 88))) : 0;
    const wide = count ? Math.min(96, Math.floor(free / count) - GAP) : 0;
    const spare = (free - count * (wide + GAP)) / (count + some.length || 1);
    // A window, something on the wall, a window, and so on.
    let x = stretch.from + (GAP + spare) / 2;
    for (let n = 0; n < Math.max(count, some.length); n++) {
      if (n < count) {
        windows.push({ x: Math.round(x), y: 10, w: wide, h: floor - 26 });
        x += wide + GAP + spare;
      }
      const prop = some[n];
      if (!prop) continue;
      const { w, h } = cut(prop);
      const box = { x: Math.round(x), y: 0, w, h };
      const lowest = Math.min(floor - 8, ...below.filter((thing) => thing.x < box.x + w && thing.x + thing.w > box.x).map(({ y }) => y - 2));
      placed.push({ ...box, y: Math.round(Math.min(lowest - h, Math.max(top, top + (floor * 0.62 - top - h) / 2))), prop, z: 0 });
      x += w + GAP + spare;
    }
  });
  return { windows, placed };
}

/** Somebody at a spot, as they are drawn. */
const figure = ({ at }: Spot): Box => ({ x: at.x - 12, y: at.y - 46, w: 24, h: 46 });

/** How deep something is that's drawn `h` high. */
const deep = (h: number) => Math.min(12, Math.max(6, Math.round(h * 0.3)));
export const footprint = ({ x, y, w, h }: Box): Box => ({ x: x + 1, y: y + h - deep(h), w: w - 2, h: deep(h) });

export interface Room extends Pick<Layout, "w" | "h" | "floor"> {
  /** Everything that has to stay in sight, as it's drawn. */
  solid: Box[];
  /** Where the floor isn't free. */
  blocked: Box[];
  /** Better left to the desks and couches on them. */
  rugs: Box[];
  /** Where people go. They have to be able to get there, and be seen there. */
  spots: Spot[];
  /** Where somebody waits for the owner. Nothing distracts from that. */
  owner: Point;
}

/** Whether something can stand here without hiding anything or being in the way. */
export function fits(room: Room, box: Box): boolean {
  const base = box.y + box.h;
  if (box.x < 2 || box.x + box.w > room.w - 2 || base < room.floor + 8 || base > room.h - 4) return false;
  const feet = footprint(box);
  return (
    !room.solid.some((other) => overlap(box, other, 2)) &&
    !room.spots.some((spot) => (base > spot.z || spot.id.startsWith("owner")) && overlap(box, figure(spot), 2)) &&
    !room.spots.some(({ walk: { x, y } }) => x > feet.x - 10 && x < feet.x + feet.w + 10 && y > feet.y - 4 && y < feet.y + feet.h + 4) &&
    new Floor({ ...room, blocked: [...room.blocked, feet] }).joins(room.spots.map(({ walk }) => walk))
  );
}

const STEP = 4;

/** Puts things on the floor, along the walls and in the corners if it can. Adds them to the room. */
export function stand(room: Room, props: OfficeProp[]): Placed[] {
  const placed: Placed[] = [];
  // All over the room, however large it is.
  const apart = Math.max(80, Math.max(room.w, room.h) * 0.27);
  for (const prop of props) {
    const { w, h } = cut(prop);
    if (!w) continue;
    const [first, last] = [room.floor + 10, room.h - 5];
    const places: { box: Box; cost: number }[] = [];
    for (let x = 3; x <= room.w - 3 - w; x += STEP)
      for (let base = last; base >= first; base -= STEP) {
        const box = { x, y: base - h, w, h };
        if (room.solid.some((other) => overlap(box, other, 2))) continue;
        const edge = Math.min(x - 3, room.w - 3 - w - x, last - base, base - first);
        const near = placed.reduce((sum, other) => sum + Math.max(0, apart - Math.hypot(other.x + other.w / 2 - x - w / 2, other.z - base)), 0);
        const owner = Math.max(0, 70 - Math.hypot(room.owner.x - x - w / 2, room.owner.y - base));
        const onRug = room.rugs.some((rug) => overlap(footprint(box), rug, 2)) ? 100 : 0;
        places.push({ box, cost: edge + near * 0.4 + owner * 0.8 + onRug });
      }
    places.sort((a, b) => a.cost - b.cost);
    const spot = places.find(({ box }) => fits(room, box));
    if (!spot) continue;
    placed.push({ ...spot.box, prop, z: spot.box.y + h });
    room.solid.push(spot.box);
    room.blocked.push(footprint(spot.box));
  }
  return placed;
}

/** Who gets something on their desk first. */
const DESKS: DeskId[] = ["senior_dev", "uiux", "pm", "second_dev", "qa", "reviewer"];

export function onDesks(desks: Layout["desks"], props: OfficeProp[]): Placed[] {
  return props.slice(0, DESKS.length).flatMap((prop, i) => {
    const desk = DESKS[i]!;
    const { x, y, facing } = desks[desk];
    const { w, h } = cut(prop);
    const south = facing === "south";
    const [middle, base] = south ? [x + 50, y + 20] : [x + 6, y + 21];
    return w ? [{ prop, desk, x: middle - Math.round(w / 2), y: base - h, w, h, z: south ? y + 36 : y + 42 }] : [];
  });
}
