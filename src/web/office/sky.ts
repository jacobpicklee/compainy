// The sky at this hour, with its clouds and snow.
import type { OfficeTheme } from "../../shared/theme.ts";
import { blank, type Picture } from "./art/art.ts";
import { mix, shade } from "./colour.ts";
import { scenery } from "./scenery.ts";

/** Hour, colour at the top, colour at the horizon. */
const SKY: [number, string, string][] = [
  [0, "#0d1230", "#2a2a55"], [5.5, "#1b2150", "#5a4272"], [7, "#4a5f9a", "#f2a67c"], [9, "#6fb1e6", "#cfe8f5"], [15, "#62a8e0", "#d6ebf2"],
  [16.7, "#5a78b8", "#f7b77e"], [18, "#35376f", "#c9707a"], [20, "#161b45", "#4a3a68"], [24, "#0d1230", "#2a2a55"],
];

export function skyAt(hour: number): [top: string, low: string] {
  const i = Math.max(1, SKY.findIndex(([from]) => from > hour));
  const [a, b] = [SKY[i - 1]!, SKY[i]!];
  const share = (hour - a[0]) / (b[0] - a[0]);
  return [mix(a[1], b[1], share), mix(a[2], b[2], share)];
}

const smooth = (x: number) => Math.min(1, Math.max(0, x)) ** 2 * (3 - 2 * Math.min(1, Math.max(0, x)));
/** 0 in daylight, 1 in the dark. */
export const nightAt = (hour: number) => Math.max(1 - smooth((hour - 5.5) / 2.5), smooth((hour - 16) / 3));

/** The same numbers every time, so the city doesn't change while you look. */
export function chance(seed: number) {
  return () => ((seed = (seed * 16807) % 2147483647) / 2147483647);
}

export interface Outside {
  sky: Picture;
  /** Or whatever else is out there. */
  city: Picture;
  /** The colour of clouds. */
  cloud: string;
}

export function outside(w: number, h: number, hour: number, place: OfficeTheme["outside"] = "city", snow = false): Outside {
  const random = chance(11);
  const night = nightAt(hour);
  const day = skyAt(hour);
  // There's no air to turn blue in space.
  const [top, low] = place === "space" ? [mix(day[0], "#07081a", 0.86), mix(day[1], "#221a44", 0.72)] : day;
  const [sky, pen] = blank(w, h);
  const bands = Math.max(10, Math.round(h / 9));
  for (let i = 0; i < bands; i++) {
    pen.fillStyle = mix(top, low, i / (bands - 1));
    pen.fillRect(0, Math.floor((i * h) / bands), w, Math.ceil(h / bands));
  }
  const stars = place === "space" ? 1 : night;
  if (stars > 0.4) {
    for (let i = 0; i < (w * h) / 700; i++) {
      pen.fillStyle = mix(random() < 0.3 ? "#ffffff" : "#aab4dd", top, 1 - stars);
      pen.fillRect(Math.floor(random() * w), Math.floor(random() ** 1.4 * h * 0.75), 1, 1);
    }
  }
  const moon = night > 0.5;
  const along = moon ? ((hour + 24 - 17) % 24) / 14 : (hour - 6) / 12;
  const [cx, cy] = [Math.round(w * (0.08 + 0.84 * along)), Math.round(h * (moon ? 0.16 : 0.14 + 0.5 * (2 * along - 1) ** 2))];
  for (let y = -9; y <= 9; y++)
    for (let x = -9; x <= 9; x++) {
      if (x * x + y * y > 84) continue;
      const crater = (x + 3) ** 2 + (y + 2) ** 2 < 9 || (x - 3) ** 2 + (y - 4) ** 2 < 4;
      pen.fillStyle = moon ? (crater ? "#cfc9a8" : "#f2ecc8") : mix("#fff3c0", low, 0.1);
      pen.fillRect(cx + x, cy + y, 1, 1);
    }

  return { sky, city: scenery(place, w, h, hour, snow), cloud: mix("#ffffff", low, night > 0.5 ? 0.78 : 0.25) };
}

/** Clouds that drift by, one screen in some minutes. */
export function drawClouds(pen: CanvasRenderingContext2D, w: number, colour: string, now: number, h = 64) {
  const under = shade(colour, -1);
  for (const [start, y, size, speed] of [[0.1, 0.12, 1, 1], [0.42, 0.28, 0.8, 0.7], [0.75, 0.18, 1.2, 1.2]] as const) {
    const x = Math.round(((start * (w + 60) + (now / 1000) * speed) % (w + 60)) - 45);
    const top = Math.round(y * h);
    pen.fillStyle = colour;
    for (const [dx, dy, cw, ch] of [[0, 4, 30, 5], [5, 1, 13, 5], [14, -2, 10, 7]] as const) pen.fillRect(x + Math.round(dx * size), top + dy, Math.round(cw * size), ch);
    pen.fillStyle = under;
    pen.fillRect(x, top + 8, Math.round(30 * size), 1);
  }
}

export function drawSnow(pen: CanvasRenderingContext2D, w: number, h: number, now: number) {
  const random = chance(5);
  pen.fillStyle = "#ffffff";
  for (let i = 0; i < (w * h) / 420; i++) {
    const [x, y, speed] = [random() * w, random() * h, 6 + random() * 8];
    pen.fillRect(Math.floor((x + Math.sin(now / 1500 + i) * 3 + w) % w), Math.floor((y + (now / 1000) * speed) % h), 1, 1);
  }
}
