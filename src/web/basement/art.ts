// The basement's own drawings, in the art's pixels and the style of the rest: a dark line
// around everything, light from the top left, a few tones per material. Most of them are drawn
// in code, because what they show changes: the water in the tank is the memory in use.
import { worn, type Drawing } from "../office/props.ts";
import { rows } from "../office/art/christmas.ts";
import type { Look } from "../office/art/art.ts";
import type { Pressure, Thermal } from "../../shared/basement.ts";

type Pen = CanvasRenderingContext2D;
export const LINE = "#16121a";

// ---- Colours ---------------------------------------------------------------

const STEEL = { hi: "#d3d8e0", mid: "#a3aab6", lo: "#737b89", deep: "#4c5260" };
const RACK = { hi: "#4a505e", mid: "#2f333e", lo: "#23262f", deep: "#191b22" };
const BOX = { hi: "#e6bf7f", mid: "#c99a5a", lo: "#a3773f", tape: "#efe2bf" };
const BRASS = { hi: "#f4d98a", mid: "#d6a63c", lo: "#a1762a" };
const WOOD = { hi: "#b07d4e", mid: "#8a5f3c", lo: "#62411f" };
export const LED = { green: "#62f28f", amber: "#ffc24a", red: "#ff5a4a", blue: "#62b8ff", off: "#1d3a2a" };

// ---- Little helpers --------------------------------------------------------

export const fill = (pen: Pen, x: number, y: number, w: number, h: number, colour: string) => {
  pen.fillStyle = colour;
  pen.fillRect(Math.round(x), Math.round(y), w, h);
};
/** A box with a line around it, lit from the top left. */
export function block(pen: Pen, x: number, y: number, w: number, h: number, tones: { hi: string; mid: string; lo: string }) {
  fill(pen, x, y, w, h, LINE);
  fill(pen, x + 1, y + 1, w - 2, h - 2, tones.mid);
  fill(pen, x + 1, y + 1, w - 2, 1, tones.hi);
  fill(pen, x + 1, y + 1, 1, h - 2, tones.hi);
  fill(pen, x + 1, y + h - 2, w - 2, 1, tones.lo);
  fill(pen, x + w - 2, y + 1, 1, h - 2, tones.lo);
}
/** On for `duty` of every `period`, each LED in its own time. */
const blink = (now: number, period: number, seed: number, duty = 0.5) => ((now / period + ((seed * 0.6180339) % 1)) % 1) < duty;
const ledColour = (on: boolean, colour: string) => (on ? colour : colour === LED.green ? LED.off : colour === LED.amber ? "#4a3510" : colour === LED.red ? "#4a1612" : "#14304a");

// ---- The server racks ------------------------------------------------------

export const RACK_SIZE = { w: 24, h: 66 };

export interface RackLook {
  /** How busy the Mac is, 0 to 1: the lights blink faster. */
  busy: number;
  /** Which of the racks, from the left. */
  index: number;
  /** The last one has the patch panel on top and the GPU's fan at the bottom. */
  last: boolean;
  gpu: number;
  christmas: boolean;
  now: number;
}

/** A rack of servers. Returns where its lights are, for the glow. */
export function rack(pen: Pen, x: number, y: number, look: RackLook): { x: number; y: number; colour: string }[] {
  const { w, h } = RACK_SIZE;
  const glows: { x: number; y: number; colour: string }[] = [];
  block(pen, x, y, w, h, RACK);
  // The top, seen a little from above.
  fill(pen, x + 1, y + 1, w - 2, 3, RACK.hi);
  fill(pen, x + 1, y + 4, w - 2, 1, RACK.deep);
  // Rails.
  fill(pen, x + 2, y + 5, 2, h - 9, STEEL.lo);
  fill(pen, x + w - 4, y + 5, 2, h - 9, STEEL.lo);
  fill(pen, x + 2, y + 5, 1, h - 9, STEEL.mid);
  const period = 1500 - Math.min(1, look.busy * 1.6) * 1300;
  let top = y + 6;
  const units = look.last ? ["patch", "server", "server", "drives", "fan"] : look.index % 2 ? ["server", "drives", "server", "server", "server", "drives"] : ["server", "server", "drives", "server", "server", "server"];
  for (const [i, unit] of units.entries()) {
    const tall = unit === "drives" ? 11 : unit === "fan" ? 14 : unit === "patch" ? 8 : 7;
    if (top + tall > y + h - 5) break;
    const seed = look.index * 13 + i * 7;
    // The front plate.
    fill(pen, x + 4, top, w - 8, tall - 1, unit === "patch" ? "#3a3f4b" : "#2a2e38");
    fill(pen, x + 4, top, w - 8, 1, "#454b59");
    fill(pen, x + 4, top + tall - 2, w - 8, 1, RACK.deep);
    if (unit === "server") {
      // Vents and two lights.
      for (let v = 0; v < 3; v++) fill(pen, x + 6 + v * 3, top + 2, 2, tall - 4, "#1c1f27");
      const colours = look.christmas ? [LED.red, LED.green] : [LED.green, LED.blue];
      colours.forEach((colour, j) => {
        const on = blink(look.now, period * (j ? 1.7 : 1), seed + j, look.busy > 0.5 && j === 0 ? 0.7 : 0.5);
        fill(pen, x + w - 8 + j * 2, top + 2, 1, 2, ledColour(on, colour));
        if (on) glows.push({ x: x + w - 8 + j * 2, y: top + 3, colour });
      });
      if (look.busy > 0.75 && i === 1) fill(pen, x + w - 8, top + 4, 1, 1, ledColour(blink(look.now, 300, seed), LED.amber));
    } else if (unit === "drives") {
      for (let d = 0; d < 4; d++) {
        fill(pen, x + 5 + d * 4, top + 1, 3, tall - 3, "#3e4452");
        fill(pen, x + 5 + d * 4, top + 1, 3, 1, "#59606f");
        const on = blink(look.now, period * 0.6, seed + d * 3, 0.35);
        fill(pen, x + 6 + d * 4, top + tall - 4, 1, 1, ledColour(on, look.christmas && d % 2 ? LED.red : LED.green));
      }
    } else if (unit === "patch") {
      for (let p = 0; p < 6; p++) {
        fill(pen, x + 5 + p * 2.4, top + 2, 2, 2, "#101217");
        fill(pen, x + 5 + p * 2.4, top + 5, 2, 1, ["#ffd24a", "#62b8ff", "#ff6a5a", "#7fd36a", "#f2f2f2", "#c78cff"][p]!);
      }
    } else if (unit === "fan") {
      // The GPU's fan, which turns faster when it works harder.
      const cx = x + w / 2 - 0.5, cy = top + tall / 2 - 1;
      fill(pen, cx - 5, cy - 5, 11, 11, "#14161c");
      const turn = (look.now / (900 - Math.min(1, look.gpu * 3) * 800)) % 1;
      pen.fillStyle = "#6b7383";
      for (let b = 0; b < 4; b++) {
        const angle = (turn + b / 4) * Math.PI * 2;
        for (let r = 1; r < 5; r++) pen.fillRect(Math.round(cx + Math.cos(angle) * r), Math.round(cy + Math.sin(angle) * r), 1, 1);
        pen.fillRect(Math.round(cx + Math.cos(angle + 0.4) * 3), Math.round(cy + Math.sin(angle + 0.4) * 3), 1, 1);
      }
      fill(pen, cx - 1, cy - 1, 3, 3, STEEL.mid);
    }
    top += tall;
  }
  // Feet.
  fill(pen, x + 2, y + h - 3, 3, 2, RACK.deep);
  fill(pen, x + w - 5, y + h - 3, 3, 2, RACK.deep);
  return glows;
}

/** The cables that go from the patch panel up through the ceiling, to the floors above. Some have tags. */
export function riser(pen: Pen, x: number, top: number, bottom: number, now: number) {
  const colours = ["#ffd24a", "#62b8ff", "#ff6a5a", "#7fd36a", "#f2f2f2", "#c78cff"];
  colours.forEach((colour, i) => {
    const cx = x + i * 2;
    for (let y = top; y < bottom; y++) {
      const sway = Math.round(Math.sin((y + i * 5) / 9) * 0.6);
      fill(pen, cx + sway - (i === 0 ? 0 : 0), y, 1, 1, colour);
    }
  });
  // Cable ties.
  for (let y = top + 6; y < bottom - 3; y += 11) fill(pen, x - 1, y, colours.length * 2 + 1, 1, "#22252d");
  // Tags, for what can't be unplugged.
  for (const [i, y] of [[1, top + 12], [4, top + 22], [2, top + 30]] as const) {
    const swing = Math.round(Math.sin(now / 900 + i) * 0.6);
    fill(pen, x + i * 2 + 1, y, 2, 1, "#d9d0b4");
    fill(pen, x + i * 2 + 2 + swing, y + 1, 6, 5, LINE);
    fill(pen, x + i * 2 + 3 + swing, y + 2, 4, 3, "#f5efd9");
    fill(pen, x + i * 2 + 3 + swing, y + 2, 4, 1, "#e5402f");
  }
}

// ---- The tube along the ceiling ---------------------------------------------

/** A pneumatic tube that carries what comes in (to the right) and what goes out (to the left). */
export function tube(pen: Pen, from: number, to: number, y: number, down: number, up: number, now: number, christmas: boolean) {
  const span = to - from;
  fill(pen, from, y, span, 1, LINE);
  fill(pen, from, y + 9, span, 1, LINE);
  pen.fillStyle = "#7fb4d455";
  pen.fillRect(from, y + 1, span, 8);
  pen.fillStyle = "#2a4a6a55";
  pen.fillRect(from, y + 7, span, 2);
  // Capsules, as many as there is traffic.
  const MB = 1024 * 1024;
  const kinds = [
    { rate: down, colour: "#8ff0a8", dark: "#2f8a4c", dir: 1 },
    { rate: up, colour: "#ffc07a", dark: "#b0602a", dir: -1 },
  ];
  for (const { rate, colour, dark, dir } of kinds) {
    const count = Math.max(1, Math.min(10, Math.round((rate / MB) * 3)));
    const speed = 0.04 + Math.min(1, rate / (3 * MB)) * 0.1;
    for (let i = 0; i < count; i++) {
      const along = ((now * speed + (i * span) / count + (dir < 0 ? span / (count * 2) : 0)) % span + span) % span;
      const px = Math.round(dir > 0 ? from + along : to - along) - 5;
      fill(pen, px, y + 2, 10, 6, LINE);
      fill(pen, px + 1, y + 3, 8, 4, colour);
      fill(pen, px + 1, y + 6, 8, 1, dark);
      fill(pen, px + (dir > 0 ? 7 : 1), y + 3, 2, 4, dark);
      fill(pen, px + 2, y + 3, 3, 1, "#ffffff");
    }
  }
  pen.fillStyle = "#ffffff66";
  pen.fillRect(from, y + 2, span, 1);
  // Brackets.
  for (let x = from + 18; x < to; x += 46) {
    fill(pen, x, y - 3, 4, 14, LINE);
    fill(pen, x + 1, y - 3, 2, 13, STEEL.mid);
    fill(pen, x + 1, y - 3, 1, 13, STEEL.hi);
  }
  if (christmas)
    for (let x = from + 6; x < to; x += 12) {
      const sag = Math.abs(Math.round(Math.sin(((x - from) / 12) * Math.PI) * 2));
      fill(pen, x, y + 10 + sag, 8, 1, "#3f9f45");
      fill(pen, x + 3, y + 11 + sag, 2, 2, ["#ff5a4a", "#ffd24a", "#62d0ff"][Math.floor(x / 12) % 3]!);
    }
}

// ---- Memory: the water tank and the bucket ---------------------------------

export const TANK_SIZE = { w: 32, h: 52 };
const WATER: Record<Pressure, [string, string, string]> = {
  normal: ["#8fd0ff", "#4a9be0", "#2c66b0"],
  warn: ["#ffd98a", "#e0a03c", "#a8661e"],
  critical: ["#ff9a8a", "#e0503c", "#a82a1e"],
};

export function tank(pen: Pen, x: number, y: number, used: number, pressure: Pressure, now: number) {
  const { w, h } = TANK_SIZE;
  // Legs.
  fill(pen, x + 4, y + h - 8, 3, 8, LINE);
  fill(pen, x + w - 7, y + h - 8, 3, 8, LINE);
  fill(pen, x + 5, y + h - 8, 1, 7, STEEL.lo);
  fill(pen, x + w - 6, y + h - 8, 1, 7, STEEL.lo);
  // The glass, with steel caps.
  const glass = { x: x + 3, y: y + 11, w: w - 6, h: h - 24 };
  fill(pen, glass.x - 1, glass.y - 1, glass.w + 2, glass.h + 2, LINE);
  fill(pen, glass.x, glass.y, glass.w, glass.h, "#cfe6f2");
  fill(pen, glass.x, glass.y, glass.w, glass.h, "#9cc4d8");
  const [light, mid, deep] = WATER[pressure];
  const level = Math.round(glass.h * Math.min(1, Math.max(0, used)));
  const surface = glass.y + glass.h - level;
  fill(pen, glass.x, surface, glass.w, level, mid);
  fill(pen, glass.x + glass.w - 4, surface, 4, level, deep);
  // Ripples on top.
  const wave = Math.floor(now / 400) % 4;
  for (let i = 0; i < glass.w; i += 4) fill(pen, glass.x + ((i + wave) % glass.w), surface, 2, 1, light);
  // Bubbles when the pressure is up.
  if (pressure !== "normal")
    for (let i = 0; i < 4; i++) {
      const t = ((now / 900 + i / 4) % 1);
      fill(pen, glass.x + 4 + i * 5, Math.round(glass.y + glass.h - 2 - t * (level - 3)), 1, 1, light);
    }
  // Shine on the glass.
  pen.fillStyle = "#ffffff66";
  pen.fillRect(glass.x + 2, glass.y + 1, 1, glass.h - 2);
  pen.fillRect(glass.x + 4, glass.y + 1, 1, Math.round(glass.h * 0.4));
  block(pen, x + 1, y + 4, w - 2, 8, STEEL);
  block(pen, x + 1, y + h - 14, w - 2, 7, STEEL);
  // The gauge on top: its needle says the pressure.
  const gx = x + 8, gy = y - 6;
  fill(pen, gx - 1, gy - 1, 13, 13, LINE);
  fill(pen, gx, gy, 11, 11, "#f2efe4");
  fill(pen, gx + 1, gy + 7, 3, 2, "#7fd36a");
  fill(pen, gx + 4, gy + 2, 3, 2, "#ffc24a");
  fill(pen, gx + 7, gy + 7, 3, 2, "#ff6a5a");
  const angle = { normal: -2.4, warn: -1.57, critical: -0.7 }[pressure] + Math.sin(now / 300) * 0.06;
  pen.fillStyle = LINE;
  for (let r = 0; r < 5; r++) pen.fillRect(Math.round(gx + 5 + Math.cos(angle) * r), Math.round(gy + 6 + Math.sin(angle) * r), 1, 1);
  fill(pen, x + 12, y + 4, 3, 2, LINE);
  // A pipe from the bottom, to the bucket.
  fill(pen, x + w - 2, y + h - 12, 6, 3, LINE);
  fill(pen, x + w - 2, y + h - 11, 5, 1, STEEL.mid);
}

export const BUCKET_SIZE = { w: 14, h: 13 };
export function bucket(pen: Pen, x: number, y: number, used: number, dripping: boolean, now: number) {
  const { w, h } = BUCKET_SIZE;
  // The tap above it.
  fill(pen, x + 3, y - 14, 3, 8, LINE);
  fill(pen, x + 4, y - 14, 1, 7, STEEL.mid);
  if (dripping) {
    const t = (now / 700) % 1;
    fill(pen, x + 4, Math.round(y - 6 + t * 9), 1, 2, "#62b0f0");
  }
  pen.fillStyle = LINE;
  pen.fillRect(x, y + 2, w, h - 2);
  pen.fillRect(x + 1, y + h - 1, w - 2, 1);
  fill(pen, x + 1, y + 3, w - 2, h - 5, STEEL.mid);
  fill(pen, x + 1, y + 3, 2, h - 5, STEEL.hi);
  fill(pen, x + w - 3, y + 3, 2, h - 5, STEEL.lo);
  fill(pen, x + 1, y + 2, w - 2, 2, "#2a3040");
  const water = Math.max(1, Math.round(used * 6));
  fill(pen, x + 2, y + 2, w - 4, 1, water > 2 ? "#4a9be0" : "#2a3040");
  // Handle.
  fill(pen, x + 2, y - 1, w - 4, 1, LINE);
  fill(pen, x + 1, y, 1, 2, LINE);
  fill(pen, x + w - 2, y, 1, 2, LINE);
}

// ---- Disk: shelves of boxes -------------------------------------------------

export const SHELVES_SIZE = { w: 40, h: 54 };
export function shelves(pen: Pen, x: number, y: number, used: number) {
  const { w, h } = SHELVES_SIZE;
  const levels = 4, slots = 4;
  const step = Math.floor((h - 4) / levels);
  const filled = Math.round(used * levels * slots);
  let n = 0;
  // Uprights behind.
  fill(pen, x, y, 3, h, LINE);
  fill(pen, x + w - 3, y, 3, h, LINE);
  fill(pen, x + 1, y + 1, 1, h - 1, STEEL.mid);
  fill(pen, x + w - 2, y + 1, 1, h - 1, STEEL.lo);
  for (let level = levels - 1; level >= 0; level--) {
    const base = y + 3 + (level + 1) * step;
    for (let s = 0; s < slots; s++) {
      const index = (levels - 1 - level) * slots + s;
      if (index >= filled) continue;
      n++;
      const bw = 8, bh = [8, 9, 7, 9][(index * 7) % 4]!;
      const bx = x + 3 + s * 8.5;
      block(pen, bx, base - bh, bw, bh, BOX);
      fill(pen, bx + 3, base - bh + 1, 2, bh - 2, BOX.tape);
    }
    // The shelf itself.
    fill(pen, x + 1, base, w - 2, 3, LINE);
    fill(pen, x + 2, base, w - 4, 1, STEEL.hi);
    fill(pen, x + 2, base + 1, w - 4, 1, STEEL.mid);
  }
  fill(pen, x + 1, y, w - 2, 3, LINE);
  fill(pen, x + 2, y + 1, w - 4, 1, STEEL.hi);
  return n;
}

// ---- Heat: the air conditioner and the thermometer --------------------------

const HEAT: Record<Thermal, number> = { nominal: 0.3, fair: 0.5, serious: 0.75, critical: 0.95 };

export const AIRCON_SIZE = { w: 40, h: 17 };
export function aircon(pen: Pen, x: number, y: number, thermal: Thermal, now: number) {
  const { w, h } = AIRCON_SIZE;
  block(pen, x, y, w, h, { hi: "#f4f4f0", mid: "#dcddd6", lo: "#b3b5ad" });
  for (let i = 0; i < 4; i++) fill(pen, x + 3, y + 8 + i * 2, w - 6, 1, "#9a9c94");
  fill(pen, x + w - 7, y + 3, 2, 2, thermal === "serious" || thermal === "critical" ? LED.red : LED.green);
  // Cool air, drifting down.
  const t = (now / 1400) % 1;
  pen.fillStyle = thermal === "nominal" ? "#bfe6ff55" : "#bfe6ff99";
  for (let i = 0; i < 4; i++) pen.fillRect(x + 6 + i * 8 + Math.round(Math.sin((t + i) * 6) * 1), y + h + 1 + Math.round(t * 8), 3, 1);
}

export const THERMOMETER_SIZE = { w: 8, h: 28 };
export function thermometer(pen: Pen, x: number, y: number, thermal: Thermal) {
  const { w, h } = THERMOMETER_SIZE;
  fill(pen, x, y, w, h - 5, LINE);
  fill(pen, x + 1, y + 1, w - 2, h - 7, "#f2efe4");
  fill(pen, x + 3, y + 3, 2, h - 9, "#c9c4b4");
  const level = Math.round((h - 10) * HEAT[thermal]);
  fill(pen, x + 3, y + h - 6 - level, 2, level, "#e5402f");
  for (let i = 0; i < 5; i++) fill(pen, x + 1, y + 4 + i * 4, 1, 1, "#8a8476");
  fill(pen, x + 1, y + h - 7, w - 2, 7, LINE);
  fill(pen, x + 2, y + h - 6, w - 4, 5, "#e5402f");
  fill(pen, x + 2, y + h - 6, 2, 2, "#ff8a6a");
}

// ---- The breaker box: what starts with the Mac -------------------------------

export const BREAKERS_SIZE = { w: 26, h: 34 };
export function breakers(pen: Pen, x: number, y: number, switches: { on: boolean; taped: boolean; orphan: boolean }[]) {
  const { w, h } = BREAKERS_SIZE;
  block(pen, x, y, w, h, { hi: "#c7ccd3", mid: "#9ea5b0", lo: "#727a88" });
  fill(pen, x + 3, y + 3, w - 6, h - 6, "#3a3f4b");
  const half = Math.ceil(switches.length / 2);
  switches.forEach(({ on, taped, orphan }, i) => {
    const column = i < half ? 0 : 1;
    const row = i < half ? i : i - half;
    const sx = x + 5 + column * 9, sy = y + 5 + row * 5;
    fill(pen, sx, sy, 7, 4, "#1e2128");
    fill(pen, sx + 1, sy + (on ? 0 : 2), 2, 2, on ? "#e9e6dc" : "#8a8a8a");
    fill(pen, sx + 4, sy + 1, 2, 1, "#a7adb8");
    if (taped) fill(pen, sx, sy + 1, 7, 2, "#f2ebce");
    if (orphan) fill(pen, sx + 6, sy, 1, 3, LED.red);
  });
  // The door, open to the side.
  fill(pen, x + w, y + 2, 3, h - 4, LINE);
  fill(pen, x + w, y + 3, 2, h - 6, "#8a919c");
  // A warning sticker.
  fill(pen, x + 9, y + h - 4, 8, 2, "#ffd24a");
  fill(pen, x + 10, y + h - 4, 2, 2, LINE);
  fill(pen, x + 14, y + h - 4, 2, 2, LINE);
}

// ---- The padlocks: security settings ----------------------------------------

export const LOCKS_SIZE = { w: 40, h: 20 };
/** One that couldn't be read is closed, and grey. */
export function padlocks(pen: Pen, x: number, y: number, locks: (boolean | null)[]) {
  const { w, h } = LOCKS_SIZE;
  block(pen, x, y, w, h, WOOD);
  for (let i = 0; i < 18; i++) fill(pen, x + 3 + ((i * 7) % (w - 6)), y + 3 + ((i * 5) % (h - 6)), 1, 1, WOOD.lo);
  const step = (w - 4) / Math.max(1, locks.length);
  locks.forEach((locked, i) => {
    const lx = Math.round(x + 3 + i * step + step / 2 - 3);
    const ly = y + 9;
    fill(pen, lx + 2, y + 3, 2, 2, STEEL.deep);
    // The shackle: closed, or lifted and turned when open.
    const closed = locked !== false;
    const lift = closed ? 0 : 2;
    fill(pen, lx + (closed ? 1 : 2), ly - 4 - lift, 4, 1, LINE);
    fill(pen, lx + (closed ? 1 : 2), ly - 4 - lift, 1, 4, LINE);
    fill(pen, lx + (closed ? 4 : 5), ly - 4 - lift, 1, closed ? 4 : 2, LINE);
    block(pen, lx, ly, 6, 6, locked === null ? STEEL : locked ? BRASS : { hi: "#ffb0a0", mid: "#e5604f", lo: "#a8322a" });
    fill(pen, lx + 2, ly + 2, 2, 2, LINE);
  });
}

// ---- The dial and the emergency stop -----------------------------------------

export const DIAL_SIZE = { w: 32, h: 30 };
export function dial(pen: Pen, x: number, y: number, mode: "observe" | "assist" | "autopilot", paused: boolean, now: number) {
  const { w, h } = DIAL_SIZE;
  block(pen, x, y, w, h, { hi: "#c7ccd3", mid: "#9ea5b0", lo: "#727a88" });
  // Screws.
  for (const [dx, dy] of [[2, 2], [w - 4, 2], [2, h - 4], [w - 4, h - 4]] as const) fill(pen, x + dx, y + dy, 2, 2, "#5a616e");
  // The dial: three marks, and a knob that points at one.
  const cx = x + 16, cy = y + 11;
  fill(pen, cx - 6, cy - 6, 13, 13, LINE);
  fill(pen, cx - 5, cy - 5, 11, 11, "#2a2e38");
  fill(pen, cx - 4, cy - 4, 9, 9, "#4a505e");
  fill(pen, cx - 4, cy - 4, 9, 1, "#6a7180");
  const marks = { observe: [-8, 1], assist: [0, -8], autopilot: [8, 1] } as const;
  for (const [name, [mx, my]] of Object.entries(marks)) fill(pen, cx + mx, cy + my, 1, 1, name === mode ? LED.amber : "#2a2e38");
  const angle = { observe: Math.PI * 1.05, assist: Math.PI * 1.5, autopilot: Math.PI * 1.95 }[mode];
  pen.fillStyle = "#f2efe4";
  for (let r = 0; r < 4; r++) pen.fillRect(Math.round(cx + Math.cos(angle) * r), Math.round(cy + Math.sin(angle) * r), 1, 1);
  // The big red button, in a striped guard. It glows while everything is stopped.
  const bx = x + 9, by = y + 20;
  for (let i = 0; i < 14; i++) fill(pen, bx + i, by + 4, 1, 3, Math.floor(i / 2) % 2 ? LINE : "#ffd24a");
  const lit = paused && Math.floor(now / 500) % 2 === 0;
  fill(pen, bx + 2, by - 1, 10, 6, LINE);
  fill(pen, bx + 3, by, 8, 4, lit ? "#ff7a5a" : "#d8402f");
  fill(pen, bx + 3, by, 8, 1, lit ? "#ffc2a8" : "#ff8a6a");
  fill(pen, bx + 3, by + 3, 8, 1, "#9a2a22");
}

// ---- The logbook on its nail ------------------------------------------------

export const LOGBOOK_SIZE = { w: 13, h: 18 };
export function logbook(pen: Pen, x: number, y: number) {
  fill(pen, x + 6, y, 1, 1, STEEL.deep);
  fill(pen, x + 4, y + 1, 1, 2, "#c9b98a");
  fill(pen, x + 8, y + 1, 1, 2, "#c9b98a");
  block(pen, x, y + 3, 13, 15, { hi: "#4a4a4a", mid: "#2a2a2e", lo: "#1a1a1c" });
  // Marbled cover, and the white label.
  for (const [dx, dy] of [[3, 6], [8, 8], [5, 12], [9, 14], [2, 15]] as const) fill(pen, x + dx, y + dy, 2, 1, "#d9d6cc");
  fill(pen, x + 3, y + 8, 7, 4, "#f2efe4");
  fill(pen, x + 4, y + 9, 5, 1, "#8a8476");
  fill(pen, x + 4, y + 10, 3, 1, "#8a8476");
}

// ---- The parts cabinet: what's in the Mac -----------------------------------

export const CABINET_SIZE = { w: 32, h: 46 };
export function cabinet(pen: Pen, x: number, y: number) {
  const { w, h } = CABINET_SIZE;
  block(pen, x, y, w, h, { hi: "#7fa0c4", mid: "#5b7fa8", lo: "#3f5f86" });
  for (let row = 0; row < 7; row++)
    for (let column = 0; column < 3; column++) {
      const dx = x + 3 + column * 9, dy = y + 3 + row * 6;
      fill(pen, dx, dy, 8, 5, "#2c4466");
      fill(pen, dx + 1, dy + 1, 6, 3, "#e9ecf0");
      fill(pen, dx + 2, dy + 2, 4, 1, (row + column) % 3 ? "#9aa1ad" : "#e5604f");
    }
  fill(pen, x + 2, y + h - 3, w - 4, 1, "#2c4466");
}

// ---- The switchboard: programs that run --------------------------------------

export const SWITCHBOARD_SIZE = { w: 42, h: 44 };
export function switchboard(pen: Pen, x: number, y: number, lamps: { busy: number; guarded: boolean }[], now: number) {
  const { w, h } = SWITCHBOARD_SIZE;
  // The upright panel.
  block(pen, x + 2, y, w - 4, 30, WOOD);
  fill(pen, x + 5, y + 3, w - 10, 24, "#2a1f18");
  lamps.slice(0, 12).forEach(({ busy, guarded }, i) => {
    const column = i % 6, row = Math.floor(i / 6);
    const jx = x + 7 + column * 5, jy = y + 6 + row * 10;
    // A lamp, lit by how busy it is, and a jack under it.
    const on = busy > 0.02 && blink(now, 1800 - Math.min(1, busy) * 1500, i, 0.4 + Math.min(0.5, busy));
    fill(pen, jx, jy, 3, 2, on ? (guarded ? LED.amber : "#ffe9a0") : "#5a4a30");
    fill(pen, jx, jy + 4, 3, 3, BRASS.lo);
    fill(pen, jx + 1, jy + 5, 1, 1, LINE);
  });
  // Cords plugged in, hanging in loops.
  const cords = [[0, 3, "#d8402f"], [2, 7, "#3f74b8"], [4, 9, "#e0a12c"]] as const;
  for (const [from, to, colour] of cords) {
    const ax = x + 8 + from * 5, bx = x + 8 + (to % 6) * 5;
    for (let i = 0; i <= 10; i++) {
      const t = i / 10;
      const px = Math.round(ax + (bx - ax) * t), py = Math.round(y + 11 + Math.sin(t * Math.PI) * 9 + (to >= 6 ? t * 10 : 0));
      fill(pen, px, py, 1, 1, colour);
    }
  }
  // The desk in front, with its keys.
  block(pen, x, y + 29, w, 8, WOOD);
  for (let i = 0; i < 6; i++) fill(pen, x + 5 + i * 6, y + 31, 2, 3, i % 2 ? BRASS.mid : "#e9e6dc");
  block(pen, x + 3, y + 36, w - 6, h - 36, { hi: WOOD.mid, mid: WOOD.lo, lo: "#45290f" });
}

// ---- Junk and the cage -------------------------------------------------------

export const JUNK_SIZE = { w: 62, h: 34 };
/** As much junk as there is space to free, up to a big pile. */
export function junk(pen: Pen, x: number, y: number, gigabytes: number) {
  const { w, h } = JUNK_SIZE;
  const base = y + h;
  const amount = Math.min(1, gigabytes / 60);
  const pieces: [dx: number, bw: number, bh: number, lift: number, kind: "box" | "bag" | "crt" | "paper"][] = [
    [2, 18, 12, 0, "box"], [20, 16, 14, 0, "bag"], [36, 18, 11, 0, "box"], [8, 14, 10, 12, "box"], [26, 16, 12, 13, "crt"], [44, 14, 9, 11, "box"], [16, 12, 8, 22, "box"], [54, 7, 4, 0, "paper"],
  ];
  pieces.slice(0, Math.max(2, Math.round(amount * pieces.length))).forEach(([dx, bw, bh, lift, kind]) => {
    const px = x + dx, py = base - lift - bh;
    if (kind === "box") {
      block(pen, px, py, bw, bh, BOX);
      fill(pen, px + Math.floor(bw / 2) - 1, py + 1, 3, bh - 2, BOX.tape);
    } else if (kind === "bag") {
      fill(pen, px + 2, py, bw - 4, bh, LINE);
      fill(pen, px, py + 3, bw, bh - 3, LINE);
      fill(pen, px + 1, py + 4, bw - 2, bh - 5, "#3a3e4a");
      fill(pen, px + 3, py + 1, bw - 6, 3, "#3a3e4a");
      fill(pen, px + 3, py + 5, 3, bh - 8, "#545a6a");
      fill(pen, px + bw / 2 - 1, py - 2, 3, 3, LINE);
    } else if (kind === "crt") {
      block(pen, px, py, bw, bh, { hi: "#e8e2d0", mid: "#cfc8b4", lo: "#a9a28c" });
      fill(pen, px + 2, py + 2, bw - 5, bh - 5, "#2a3a34");
      fill(pen, px + 3, py + 3, 2, 2, "#4a6a5c");
    } else {
      fill(pen, px, py, bw, bh, LINE);
      fill(pen, px + 1, py + 1, bw - 2, bh - 2, "#f2efe4");
    }
  });
}

export const CAGE_SIZE = { w: 38, h: 38 };
export function cage(pen: Pen, x: number, y: number, inside: number, now: number) {
  const { w, h } = CAGE_SIZE;
  // What was put away, behind the wire.
  for (let i = 0; i < Math.min(3, inside); i++) {
    const bx = x + 6 + i * 10, by = y + h - 14;
    block(pen, bx, by, 10, 11, { hi: "#e8e2d0", mid: "#c9c2ae", lo: "#a39c88" });
    fill(pen, bx + 3, by + 3, 4, 4, "#e5402f");
  }
  pen.fillStyle = "#16121a";
  pen.fillRect(x, y, w, 1);
  pen.fillRect(x, y + h - 1, w, 1);
  pen.fillRect(x, y, 1, h);
  pen.fillRect(x + w - 1, y, 1, h);
  pen.fillStyle = "#8f98a8";
  for (let i = 4; i < w - 1; i += 4) pen.fillRect(x + i, y + 1, 1, h - 2);
  for (let i = 4; i < h - 1; i += 4) pen.fillRect(x + 1, y + i, w - 2, 1);
  // The padlock on the door.
  const lx = x + w - 10, ly = y + 15;
  fill(pen, lx + 1, ly - 3, 4, 1, LINE);
  fill(pen, lx + 1, ly - 3, 1, 3, LINE);
  fill(pen, lx + 4, ly - 3, 1, 3, LINE);
  block(pen, lx, ly, 6, 6, BRASS);
  if (Math.floor(now / 3000) % 5 === 0) fill(pen, lx + 1, ly + 1, 1, 1, "#ffffff");
}

// ---- The help desk -----------------------------------------------------------

export const COUNTER_SIZE = { w: 104, h: 30 };
export function counter(pen: Pen, x: number, y: number, orders: number, hover: boolean, now: number) {
  const { w, h } = COUNTER_SIZE;
  // The top, and the front panel.
  block(pen, x, y, w, 7, { hi: "#e9e3cf", mid: "#d3cbb2", lo: "#a79f86" });
  block(pen, x + 2, y + 6, w - 4, h - 6, { hi: "#4fb3ad", mid: "#2f9a94", lo: "#1f6f6a" });
  for (let i = 0; i < 3; i++) fill(pen, x + 8 + i * 33, y + 10, 22, h - 14, "#2a8a84");
  // A bell.
  const bx = x + 18, by = y - 5;
  fill(pen, bx, by + 4, 9, 2, LINE);
  fill(pen, bx + 1, by, 7, 5, LINE);
  fill(pen, bx + 2, by + 1, 5, 3, BRASS.mid);
  fill(pen, bx + 2, by + 1, 2, 1, BRASS.hi);
  fill(pen, bx + 4, by - 1, 1, 1, LINE);
  // The tray, with a sheet for every work order that waits.
  const tx = x + w - 30, ty = y - 4;
  fill(pen, tx - 1, ty, 22, 5, hover ? "#fff6c9" : LINE);
  fill(pen, tx, ty + 1, 20, 3, "#7a828f");
  for (let i = 0; i < Math.min(5, orders); i++) {
    const sy = ty - 2 - i * 2;
    fill(pen, tx + 2, sy, 16, 3, LINE);
    fill(pen, tx + 3, sy + 1, 14, 1, i % 2 ? "#f5f1e2" : "#e4dcc4");
    fill(pen, tx + 13, sy + 1, 3, 1, "#d9402a");
  }
  if (orders && Math.floor(now / 600) % 2 === 0) fill(pen, tx + 20, ty - 6, 2, 2, LED.amber);
}

// ---- A workbench, with a Mac mini opened up -------------------------------

export const BENCH_SIZE = { w: 50, h: 34 };
export function bench(pen: Pen, x: number, y: number, now: number) {
  const { w, h } = BENCH_SIZE;
  // Legs and the top.
  fill(pen, x + 3, y + 16, 3, h - 16, LINE);
  fill(pen, x + w - 6, y + 16, 3, h - 16, LINE);
  fill(pen, x + 4, y + 16, 1, h - 17, WOOD.lo);
  fill(pen, x + w - 5, y + 16, 1, h - 17, WOOD.lo);
  fill(pen, x + 4, y + h - 8, w - 8, 2, LINE);
  block(pen, x, y + 12, w, 6, WOOD);
  // The Mac mini, its lid off beside it.
  block(pen, x + 8, y + 6, 18, 7, STEEL);
  fill(pen, x + 10, y + 8, 14, 3, "#2f6a3a");
  fill(pen, x + 12, y + 9, 3, 1, "#d6a63c");
  fill(pen, x + 17, y + 9, 4, 1, "#1a1a1a");
  fill(pen, x + 28, y + 10, 12, 3, LINE);
  fill(pen, x + 29, y + 10, 10, 2, STEEL.hi);
  // A screwdriver, and a lamp leaning over.
  fill(pen, x + 30, y + 8, 7, 1, "#e5402f");
  fill(pen, x + 37, y + 8, 4, 1, STEEL.mid);
  fill(pen, x + w - 9, y, 2, 12, LINE);
  fill(pen, x + w - 15, y, 8, 4, LINE);
  fill(pen, x + w - 14, y + 1, 6, 2, "#e8c23a");
  if (Math.floor(now / 2500) % 7 === 0) fill(pen, x + 11, y + 9, 1, 1, "#ffffff");
}

// ---- The little server under the desk: compAIny itself ------------------------

export const SELF_SIZE = { w: 10, h: 17 };
export function selfServer(pen: Pen, x: number, y: number, now: number) {
  block(pen, x, y, 10, 17, RACK);
  for (let i = 0; i < 3; i++) fill(pen, x + 3, y + 7 + i * 2, 4, 1, "#1c1f27");
  const on = blink(now, 700, 3, 0.6);
  fill(pen, x + 3, y + 3, 2, 2, ledColour(on, LED.blue));
  fill(pen, x + 6, y + 3, 1, 1, LED.green);
}

// ---- The light over the door -----------------------------------------------

export const BEACON_SIZE = { w: 12, h: 10 };
export function beacon(pen: Pen, x: number, y: number, health: "good" | "warn" | "bad", paused: boolean, now: number): string {
  const colour = paused ? LED.red : { good: LED.green, warn: LED.amber, bad: LED.red }[health];
  fill(pen, x, y + 6, 12, 4, LINE);
  fill(pen, x + 1, y + 7, 10, 2, STEEL.lo);
  fill(pen, x + 2, y, 8, 7, LINE);
  fill(pen, x + 3, y + 1, 6, 6, colour);
  if (health !== "good" || paused) {
    // It turns: a bright band sweeps across.
    const band = Math.floor(now / 120) % 6;
    fill(pen, x + 3 + band, y + 1, 1, 6, "#ffffff");
  } else fill(pen, x + 4, y + 2, 2, 2, "#ffffff");
  return colour;
}

// ---- The tech's headset ----------------------------------------------------

/** Short hair with a headset over it, worn like a hat, so it goes over the hair. */
const headset: Drawing = worn({
  palette: { k: "#16121a", h: "#2b2730", H: "#4a4048", m: "#5a616e", M: "#8f98a8", o: "#e0503c" },
  frames: [
    rows(`
      ...........................
      ...........................
      ...........................
      ...........................
      .........kkkkkkkk..........
      ........kmMMMMMMmk.........
      .......kmkhhHHhhkmk........
      ......kmkhhhHHhhhkmk.......
      ......kmhhhhhhhhhhmk.......
      ......kmhhhhhhhhhhmk.......
      .....kkkhhhhhhhhhhkkk......
      .....kmmk........kmmk......
      .....kmmk........kmmk......
      .....kkkk........kmmk......
      ..................kkkk.....
      .................kk........
      ..............okk..........
    `),
  ],
});

/** Ozzie, the tech. Navy shirt, short dark hair under a headset. */
export const TECH_LOOK: Look = {
  hair: "crop",
  paint: { B: "#3a5a8c", H: "#2b2730", S: "#c98d62", P: "#2e3440" },
  wears: { name: "headset", hat: headset },
};
