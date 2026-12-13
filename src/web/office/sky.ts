// What's outside: the sky at this hour, and a city whose windows light up at night.
import { blank, picture, type Picture } from "./art/art.ts";
import { mix, shade } from "./colour.ts";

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

const LIT = ["#fcd76e", "#ffd9a0", "#b4dcff"];

function building(name: string, night: number, depth: number, low: string, random: () => number): Picture {
  const wall = mix(mix("#5b6a8c", "#1d2238", night), low, depth * 0.4);
  const glass = "#ff00fe";
  const drawing = picture(name as never, 0, {
    "+": wall, "-": shade(wall, -1), "~": shade(wall, 1), "0": glass, "|": shade(wall, -2), "*": shade(wall, -1), "=": mix("#dc8250", wall, 0.3 + depth * 0.4),
  });
  const [canvas, pen] = blank(drawing.width, drawing.height);
  pen.drawImage(drawing, 0, 0);
  const image = pen.getImageData(0, 0, canvas.width, canvas.height);
  const { data, width, height } = image;
  const isGlass = (i: number) => data[i] === 255 && data[i + 1] === 0 && data[i + 2] === 254;
  const dark = mix(wall, night > 0.5 ? "#11131f" : "#9fb6cf", 0.5);
  for (let start = 0; start < data.length; start += 4) {
    if (!isGlass(start)) continue;
    const lit = random() < night * 0.5;
    const colour = parseInt((lit ? mix(LIT[Math.floor(random() * 3)]!, wall, depth * 0.35) : dark).slice(1), 16);
    // The whole window, pixel by pixel.
    for (const todo = [start]; todo.length; ) {
      const i = todo.pop()!;
      if (i < 0 || i >= data.length || !isGlass(i)) continue;
      data.set([colour >> 16, (colour >> 8) & 255, colour & 255], i);
      const x = (i / 4) % width;
      if (x > 0) todo.push(i - 4);
      if (x < width - 1) todo.push(i + 4);
      todo.push(i - width * 4, i + width * 4);
    }
  }
  void height;
  pen.putImageData(image, 0, 0);
  return canvas;
}

export interface Outside {
  sky: Picture;
  city: Picture;
  /** The colour of clouds. */
  cloud: string;
}

/** `horizon` is how far down the city stands. */
export function outside(w: number, h: number, hour: number): Outside {
  const random = chance(11);
  const night = nightAt(hour);
  const [top, low] = skyAt(hour);
  const [sky, pen] = blank(w, h);
  const bands = Math.max(10, Math.round(h / 9));
  for (let i = 0; i < bands; i++) {
    pen.fillStyle = mix(top, low, i / (bands - 1));
    pen.fillRect(0, Math.floor((i * h) / bands), w, Math.ceil(h / bands));
  }
  if (night > 0.4) {
    for (let i = 0; i < (w * h) / 700; i++) {
      pen.fillStyle = mix(random() < 0.3 ? "#ffffff" : "#aab4dd", top, 1 - night);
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

  const [city, far] = blank(w, h);
  for (let x = -4; x < w; ) {
    const [bw, bh] = [8 + Math.floor(random() * 14), 10 + Math.floor(random() * 16)];
    const tone = mix(mix("#7c8db0", "#2b3150", night), low, 0.4);
    far.fillStyle = tone;
    far.fillRect(x, h - bh, bw, bh);
    if (night > 0.3)
      for (let i = 0; i < 4; i++) {
        far.fillStyle = mix("#fcd76e", tone, 0.4);
        far.fillRect(x + 1 + Math.floor(random() * (bw - 2)), h - bh + 2 + Math.floor(random() * (bh - 3)), 1, 1);
      }
    x += bw;
  }
  const row = (names: string[], depth: number, tallest: number, gap: number) => {
    for (let x = -10, i = Math.floor(random() * names.length); x < w; i++) {
      const tower = building(names[i % names.length]!, night, depth, low, random);
      far.drawImage(tower, x, h - Math.min(tower.height, Math.round(tallest)));
      x += tower.width + Math.floor(random() * gap);
    }
  };
  row(["building_low", "building_dome", "building_walkup", "building_sign", "building_slab"], 0.7, Math.min(h * 0.5, 48), 8);
  row(["building_setback", "building_curtain", "building_twin", "building_slab", "building_spire"], 0, Math.min(h * 0.75, 72), 34);
  return { sky, city, cloud: mix("#ffffff", low, night > 0.5 ? 0.78 : 0.25) };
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
