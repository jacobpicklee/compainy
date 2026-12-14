// The office in December: what the team hung up, put on, and forgot to take down until Epiphany.
import type { Role } from "../../shared/types.ts";
import { decorations } from "./art/christmas.ts";
import { blank, drawn, type Look, type Outfit, type Picture } from "./art/art.ts";
import { shade } from "./colour.ts";
import type { Layout } from "./layout.ts";
import { UNIFORMS } from "./looks.ts";
import { cut, worn, type Drawing } from "./props.ts";

type Pen = CanvasRenderingContext2D;
export type Decoration = keyof typeof decorations;

export const decoration = (name: Decoration): Drawing => cut(decorations[name]);
export const isDecoration = (art: string): art is Decoration => art in decorations;

/** Something to wear, maybe in another colour. */
const garment = (name: Decoration, dye?: string): Drawing => {
  const { palette, frames } = decorations[name] as { palette: Record<string, string>; frames: string[][] };
  const colours: Record<string, string> = dye ? { "#ff0001": dye, "#a00001": shade(dye, -2) } : {};
  return worn({ frames, palette: Object.fromEntries(Object.entries(palette).map(([key, colour]) => [key, colours[colour] ?? colour])) });
};

const santa = garment("santa"), elf = garment("elf");
const nightcap = { ...santa, palette: { ...santa.palette, a: "#cdbdf5", b: "#9f86dc", c: "#6f58b0" } };
const OUTFITS: Record<Role, Outfit> = {
  pm: { name: "santa", hat: santa },
  architect: { name: "red scarf", scarf: garment("scarf", "#d8402f") },
  senior_dev: { name: "gold scarf", scarf: garment("scarf", "#e0a12c") },
  junior_dev: { name: "elf", hat: elf, scarf: garment("scarf", "#d8402f") },
  qa: { name: "santa and scarf", hat: santa, scarf: garment("scarf", "#3f8f45") },
  reviewer: { name: "elf and scarf", hat: elf, scarf: garment("scarf", "#e0a12c") },
  infosec: { name: "green scarf", scarf: garment("scarf", "#3f8f45") },
  uiux: { name: "santa and blue scarf", hat: santa, scarf: garment("scarf", "#3f74b8") },
  muse: { name: "nightcap and pink scarf", hat: nightcap, scarf: garment("scarf", "#e58fc0") },
  janitor: { name: "blue santa", hat: { ...santa, palette: { ...santa.palette, a: "#86acdd", b: "#4f7ab8", c: "#365a8f" } }, overalls: UNIFORMS.janitor.overalls, scarf: garment("scarf", "#d8402f") },
  coach: { name: "santa and whistle", hat: santa, overalls: UNIFORMS.coach.overalls },
};

const festive = new WeakMap<Look, Look>();
/** Somebody in the mood for Christmas. */
export function dressed(look: Look, role: Role): Look {
  let dressedUp = festive.get(look);
  if (!dressedUp) festive.set(look, (dressedUp = { ...look, wears: OUTFITS[role] }));
  return dressedUp;
}

// ---- Lights ----------------------------------------------------------------

/** How often the little lights change. */
export const TWINKLE_MS = 1100;
/** How many different pictures of them there are. */
export const TWINKLES = 3;

const FIR = ["#7cc05a", "#3f8f45", "#276a3a", "#174a30"] as const;
export const bulbsFor = (accent: string) => ["#ff5a4a", "#ffd24a", accent, "#62d0ff"];

/** Hangs from one point to the next, in bows of about `wide`. */
export function* bows(from: number, to: number, wide: number, y: number, sag: number): Generator<{ x: number; y: number; along: number; pin: boolean }> {
  const count = Math.max(1, Math.round((to - from) / wide));
  const step = (to - from) / count;
  for (let x = from; x <= to; x++) {
    const along = ((x - from) / step) % 1;
    yield { x, y: Math.round(y + Math.sin(along * Math.PI) * sag), along: x - from, pin: along < 1 / step || x === to };
  }
}

/** One light on a string, off or with a soft glow around it. */
export function bulb(pen: Pen, x: number, y: number, colour: string, on: boolean) {
  if (on) {
    pen.fillStyle = `${colour}24`;
    pen.fillRect(x - 3, y - 2, 8, 7);
    pen.fillRect(x - 2, y - 3, 6, 9);
    pen.fillStyle = `${colour}48`;
    pen.fillRect(x - 1, y - 1, 4, 5);
  }
  pen.fillStyle = on ? colour : shade(colour, -4);
  pen.fillRect(x, y, 2, 3);
  if (!on) return;
  pen.fillStyle = "#ffffff";
  pen.fillRect(x, y, 1, 1);
}

/** A string of fir branches. */
export function fir(pen: Pen, x: number, y: number) {
  pen.fillStyle = FIR[3];
  pen.fillRect(x, y + ((x * 5) % 3 ? 3 : 4), 1, 1);
  pen.fillStyle = FIR[2];
  pen.fillRect(x, y + 1, 1, 2);
  pen.fillStyle = FIR[(x * 7) % 5 < 2 ? 0 : 1];
  pen.fillRect(x, y - ((x * 3) % 4 === 0 ? 1 : 0), 1, 2);
}

const isOn = (i: number, phase: number) => (i * 2 + phase) % TWINKLES !== 0;

/** What hangs on the wall: first what's always the same, then the lights at each moment. */
export function wallDecorations({ w, floor, board, clock }: Layout, accent: string, shirts: string[]): { still: Picture; lights: Picture[] } {
  const [still, pen] = blank(w, floor);
  const lights = Array.from({ length: TWINKLES }, () => blank(w, 24));
  const colours = bulbsFor(accent);
  let n = 0;
  // Along the top, but never over the board or the clock.
  let from = 2;
  for (const [x, to] of [[board.x - 5, board.x + board.w + 5], [clock.x - 2, clock.x + clock.w + 2], [w - 2, w]] as const) {
    const end = Math.min(x, w - 2);
    if (end - from > 26) {
      const pins: number[] = [];
      for (const at of bows(from, end, 46, 3, 4)) {
        fir(pen, at.x, at.y);
        if (at.pin) pins.push(at.x);
        if (at.along % 7 !== 4) continue;
        const colour = colours[n % colours.length]!;
        bulb(pen, at.x, at.y + 4, colour, false);
        lights.forEach(([, light], phase) => isOn(n, phase) && bulb(light, at.x, at.y + 4, colour, true));
        n++;
      }
      const ribbon = decoration("bow");
      for (const pin of pins) if (pin - 6 >= 0 && pin + 7 <= w) pen.drawImage(drawn(ribbon), pin - 6, 0);
    }
    from = to;
  }
  // A stocking for everybody, on a cord under the board.
  const low = board.y + board.h + 4;
  const step = Math.min(20, (board.w - 16) / shirts.length);
  const first = Math.round(board.x + board.w / 2 - (step * (shirts.length - 1)) / 2);
  pen.fillStyle = "#16121a";
  pen.fillRect(first - 8, low, Math.round(step * (shirts.length - 1)) + 16, 1);
  shirts.forEach((shirt, i) => {
    const sock = garment("stocking", shirt);
    pen.drawImage(drawn(sock), Math.round(first + i * step - sock.w / 2), low);
  });
  return { still, lights: lights.map(([picture]) => picture) };
}

const swags = new Map<string, Picture>();
/** Branches and lights along the front of a desk. */
export function deskLights(accent: string, phase: number, on: boolean): Picture {
  const key = `${accent} ${on ? phase : "off"}`;
  let swag = swags.get(key);
  if (!swag) {
    let pen: Pen;
    [swag, pen] = blank(56, 12);
    let n = 0;
    for (const { x, y, along } of bows(1, 54, 18, 2, 3)) {
      fir(pen, x, y);
      if (along % 7 === 3) bulb(pen, x, y + 3, bulbsFor(accent)[n % 4]!, on && isOn(n++, phase));
    }
    swags.set(key, swag);
  }
  return swag;
}

/** Snow that came to lie on something flat. */
export function snowOn(pen: Pen, x: number, y: number, w: number, high = 3) {
  for (let i = 0; i < w; i++) {
    const edge = Math.min(1, (Math.min(i, w - 1 - i) + 1) / 3);
    const top = Math.max(1, Math.round((high * 0.62 + Math.sin((x + i) * 0.23) * high * 0.24 + Math.sin((x + i) * 0.61) * high * 0.18) * edge));
    pen.fillStyle = "#ffffff";
    pen.fillRect(x + i, y - top, 1, top);
    pen.fillStyle = "#c6d6ee";
    pen.fillRect(x + i, y - 1, 1, 1);
  }
}

const tops = new WeakMap<Picture, number>();
/** A hat or antlers for an animal. `art` is how it's drawn now, which says where its head is. */
export function petHat(art: string, picture: Picture, index: number): { hat: Picture; x: number; y: number } {
  const hat = decoration(index % 2 ? "petHat" : "antlers");
  const walks = art.endsWith("walk");
  const middle = art.startsWith("cat") ? (walks ? 19 : 8) : walks ? 20 : 9;
  let top = tops.get(picture);
  if (top === undefined) {
    const { data } = picture.getContext("2d")!.getImageData(middle, 0, 1, picture.height);
    top = 0;
    while (top < picture.height - 1 && !data[top * 4 + 3]) top++;
    tops.set(picture, top);
  }
  return { hat: drawn(hat), x: middle - Math.floor(hat.w / 2), y: top - hat.h + 2 };
}
