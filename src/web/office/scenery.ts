// What's outside the windows. Every place follows the same day, and can be snowed under.
import type { OfficeTheme } from "../../shared/theme.ts";
import { blank, picture, type Picture } from "./art/art.ts";
import { mix, shade } from "./colour.ts";
import { chance, nightAt, skyAt } from "./sky.ts";

type Pen = CanvasRenderingContext2D;

/** A place at some hour. Gives the colours of the day in the colours of that hour. */
interface Scene {
  w: number;
  h: number;
  night: number;
  random(): number;
  /** `far` is from 0 to 1: how much of the sky's colour is in between. */
  tone(colour: string, far?: number): string;
  low: string;
  snow: boolean;
}

/** Snow on everything that something can fall on. */
function snowOver(canvas: Picture, deep: number, colour: string) {
  const pen = canvas.getContext("2d")!;
  const { width, height } = canvas;
  const { data } = pen.getImageData(0, 0, width, height);
  const filled = (x: number, y: number) => y >= 0 && data[(y * width + x) * 4 + 3]! > 0;
  const under = shade(colour, -1);
  for (let x = 0; x < width; x++)
    for (let y = 0; y < height; y++) {
      if (!filled(x, y) || filled(x, y - 1)) continue;
      const more = (x * 7 + y) % 3 === 0 ? 1 : 0;
      pen.fillStyle = colour;
      pen.fillRect(x, y, 1, deep + more);
      pen.fillStyle = under;
      if (filled(x, y + deep + more)) pen.fillRect(x, y + deep + more, 1, 1);
      if (deep < 2) break;
    }
}
const snowColour = ({ tone }: Scene, far = 0) => tone("#f6f9ff", far * 0.7);

export function scenery(place: OfficeTheme["outside"], w: number, h: number, hour: number, snow: boolean): Picture {
  const night = nightAt(hour);
  const low = skyAt(hour)[1];
  const scene: Scene = {
    w, h, night, low, snow, random: chance(11),
    tone: (colour, far = 0) => mix(mix(colour, mix(colour, "#141a3a", 0.72), night), low, far),
  };
  const [canvas, pen] = blank(w, h);
  PLACES[place](pen, scene);
  return canvas;
}

// ---- City ------------------------------------------------------------------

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
  const { data, width } = image;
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
  pen.putImageData(image, 0, 0);
  return canvas;
}

function city(far: Pen, scene: Scene) {
  const { w, h, night, low, random, snow } = scene;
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
      if (snow) snowOver(tower, 1, snowColour(scene, depth));
      far.drawImage(tower, x, h - Math.min(tower.height, Math.round(tallest)));
      x += tower.width + Math.floor(random() * gap);
    }
  };
  row(["building_low", "building_dome", "building_walkup", "building_sign", "building_slab"], 0.7, Math.min(h * 0.5, 48), 8);
  row(["building_setback", "building_curtain", "building_twin", "building_slab", "building_spire"], 0, Math.min(h * 0.75, 72), 34);
}

// ---- Land ------------------------------------------------------------------

/** A ridge from side to side. `top` says how far down it is at every x. */
function ridge({ w, h }: Scene, top: (x: number) => number, colour: string, light?: (x: number, y: number, top: number) => string | null): Picture {
  const [canvas, pen] = blank(w, h);
  for (let x = 0; x < w; x++) {
    const y = Math.round(top(x));
    pen.fillStyle = colour;
    pen.fillRect(x, y, 1, h - y);
    if (!light) continue;
    for (let j = y; j < h; j++) {
      const other = light(x, j, y);
      if (!other) continue;
      pen.fillStyle = other;
      pen.fillRect(x, j, 1, 1);
    }
  }
  return canvas;
}
const hills = (middle: number, high: number, long: number, shift: number) => (x: number) => middle - high * (Math.sin(x / long + shift) * 0.6 + Math.sin(x / (long * 0.37) + shift * 3) * 0.4);

/** A fir, as high as `size`, with its feet at the bottom. */
function fir(size: number, colour: string): Picture {
  const wide = Math.round(size * 0.52) | 1;
  const [canvas, pen] = blank(wide, size);
  const middle = (wide - 1) / 2;
  pen.fillStyle = shade(colour, -3);
  pen.fillRect(middle - 1, size - 3, 2, 3);
  const tiers = Math.max(2, Math.round(size / 9));
  for (let y = 0; y < size - 3; y++) {
    const tier = (y / (size - 3)) * tiers;
    const half = Math.min(middle, (middle * (0.25 + 0.75 * (Math.floor(tier) / tiers)) * (0.35 + 0.65 * (tier % 1))) + (tier % 1) * 1.2);
    for (let x = Math.ceil(-half); x <= half; x++) {
      pen.fillStyle = tier % 1 > 0.82 ? shade(colour, -1.6) : x < -half * 0.2 ? shade(colour, 1) : x > half * 0.45 ? shade(colour, -1) : colour;
      pen.fillRect(middle + x, y, 1, 1);
    }
  }
  return canvas;
}

/** A round tree, such as a maple. */
function maple(size: number, colour: string, bark: string, random: () => number): Picture {
  const wide = Math.round(size * 0.85);
  const [canvas, pen] = blank(wide, size);
  pen.fillStyle = bark;
  pen.fillRect(Math.round(wide / 2) - 1, Math.round(size * 0.6), 3, size);
  pen.fillStyle = shade(bark, -1.5);
  pen.fillRect(Math.round(wide / 2) + 1, Math.round(size * 0.6), 1, size);
  const balls = [[0.5, 0.3, 0.3], [0.28, 0.45, 0.25], [0.72, 0.45, 0.25], [0.5, 0.5, 0.3]] as const;
  for (let y = 0; y < size * 0.8; y++)
    for (let x = 0; x < wide; x++) {
      const inside = balls.some(([bx, by, r]) => (x / wide - bx) ** 2 + ((y / size - by) * 1.12) ** 2 < r * r * 0.95);
      if (!inside) continue;
      const light = x / wide * 0.6 + y / size + (random() - 0.5) * 0.18;
      pen.fillStyle = shade(colour, light < 0.45 ? 1.4 : light < 0.8 ? 0 : -1.4);
      pen.fillRect(x, y, 1, 1);
    }
  return canvas;
}

/** A row of things with their feet on a line. */
function row({ w }: Scene, pen: Pen, from: number, gap: () => number, base: (x: number) => number, make: () => Picture) {
  for (let x = from; x < w; ) {
    const tree = make();
    pen.drawImage(tree, x, Math.round(base(x + tree.width / 2)) - tree.height + 1);
    x += Math.max(3, Math.round(tree.width * 0.6 + gap()));
  }
}

function forest(pen: Pen, scene: Scene) {
  const { w, h, random, tone, snow, night } = scene;
  const white = (picture: Picture, far: number, deep = 1) => {
    if (snow) snowOver(picture, deep, snowColour(scene, far));
    return picture;
  };
  pen.drawImage(white(ridge(scene, hills(h * 0.5, h * 0.1, 46, 1), tone("#7fa695", 0.55)), 0.55), 0, 0);
  row(scene, pen, -6, () => random() * 3, hills(h * 0.72, h * 0.05, 38, 2), () => white(fir(Math.round(h * (0.2 + random() * 0.12)), tone("#5c8f78", 0.38)), 0.4));
  pen.drawImage(white(ridge(scene, hills(h * 0.74, h * 0.04, 38, 2), tone("#4f8a5c", 0.22)), 0.2, snow ? 5 : 1), 0, 0);
  const leaves = ["#4f9a4a", "#e0812f", "#5aa850", "#3f8a4c", "#d9a52f", "#4f9a4a", "#c8542f"];
  let i = 0;
  row(scene, pen, -8, () => 1 + random() * 12, () => h * 0.9, () => {
    const colour = leaves[i++ % leaves.length]!;
    return i % 3 ? white(maple(Math.round(h * (0.28 + random() * 0.18)), tone(colour, 0.08), tone("#7a5232", 0.08), random), 0) : white(fir(Math.round(h * (0.36 + random() * 0.22)), tone("#34785a", 0.08)), 0);
  });
  pen.drawImage(ridge(scene, hills(h * 0.87, 2, 22, 4), snow ? snowColour(scene) : tone("#62a552"), (x, y, top) => (y - top < 1 ? (snow ? "#ffffff" : tone("#93cf6a")) : (x * 7 + y * 3) % 23 === 0 ? tone(snow ? "#cfdcf2" : "#4c8c44") : null)), 0, 0);
  // Houses in the shape of mushrooms.
  for (let x = Math.round(w * 0.09); x < w; x += 178) {
    const y = Math.round(h * 0.89);
    pen.fillStyle = tone("#f0e2c4");
    pen.fillRect(x + 3, y - 8, 7, 10);
    pen.fillStyle = tone("#c9b48c");
    pen.fillRect(x + 8, y - 8, 2, 10);
    pen.fillStyle = night > 0.3 ? "#ffd76e" : tone("#6a4a34");
    pen.fillRect(x + 5, y - 6, 3, 3);
    for (let j = 0; j < 8; j++) {
      const half = Math.round(8 * Math.sqrt(1 - ((7 - j) / 8) ** 2));
      pen.fillStyle = j < 3 && snow ? snowColour(scene) : tone(j < 3 ? "#f0604a" : "#d0402f");
      pen.fillRect(x + 6 - half, y - 16 + j, half * 2 + 1, 1);
    }
    pen.fillStyle = tone("#fff3da");
    for (const [dx, dy] of [[1, -11], [8, -12], [4, -14]] as const) pen.fillRect(x + dx, y + dy, 2, 2);
  }
}

function mountains(pen: Pen, scene: Scene) {
  const { w, h, random, tone, snow } = scene;
  const peaks = (middle: number, high: number, long: number, shift: number) => {
    const points = Array.from({ length: Math.ceil(w / long) + 3 }, (_, i) => ({ x: (i - 1) * long + (random() - 0.5) * long * 0.6 + shift, y: i % 2 ? middle - high * (0.6 + random() * 0.4) : middle + high * random() * 0.4 }));
    return (x: number) => {
      const i = Math.max(1, points.findIndex((p) => p.x > x));
      const [a, b] = [points[i - 1]!, points[i]!];
      return a.y + ((b.y - a.y) * (x - a.x)) / (b.x - a.x) + ((x * 13) % 7) / 4;
    };
  };
  const range = (top: (x: number) => number, rock: string, far: number, white: number) => {
    const [lit, dark, cap, capDark] = [tone(shade(rock, 1), far), tone(shade(rock, -1.2), far), tone("#ffffff", far), tone("#b9cbe6", far)];
    return ridge(scene, top, tone(rock, far), (x, y, at) => {
      const right = top(x + 2) > top(x - 2); // the side away from the sun
      const ice = y < white + ((x * 5) % 4) * 2 - 3 || (snow && y - at < 3);
      if (ice) return right ? capDark : cap;
      return right ? dark : (x + y * 2) % 13 < 2 ? lit : null;
    });
  };
  pen.drawImage(range(peaks(h * 0.58, h * 0.42, Math.max(26, h * 0.42), 0), "#8a94b4", 0.5, h * 0.42), 0, 0);
  pen.drawImage(range(peaks(h * 0.72, h * 0.34, Math.max(20, h * 0.3), 12), "#6b7698", 0.25, h * (snow ? 0.62 : 0.5)), 0, 0);
  const white = (picture: Picture, deep = 1) => {
    if (snow) snowOver(picture, deep, snowColour(scene, 0.1));
    return picture;
  };
  row(scene, pen, -6, () => random() * 5, hills(h * 0.86, h * 0.04, 30, 2), () => white(fir(Math.round(h * (0.14 + random() * 0.14)), tone("#3f7a5c", 0.12))));
  pen.drawImage(ridge(scene, hills(h * 0.84, h * 0.04, 30, 2), snow ? snowColour(scene) : tone("#6aa35a", 0.05), (x, y, top) => (y - top < 1 ? (snow ? "#ffffff" : tone("#9acb74")) : (x * 7 + y * 3) % 19 === 0 ? tone(snow ? "#cfdcf2" : "#558c4a") : null)), 0, 0);
}

function sea(pen: Pen, scene: Scene) {
  const { w, h, random, tone, snow, night, low } = scene;
  const line = Math.round(h * 0.56);
  // An island with a lighthouse.
  const ix = Math.round(w * 0.72);
  const [island, rock] = blank(60, 46);
  for (let x = 0; x < 60; x++) {
    const high = Math.round(11 * Math.sin((x / 59) * Math.PI) ** 0.7 + ((x * 11) % 5) * 0.5);
    rock.fillStyle = tone(x < 26 ? "#7f9a6a" : "#5f7c58", 0.2);
    rock.fillRect(x, 46 - high, 1, high);
    rock.fillStyle = tone("#8a8378", 0.2);
    rock.fillRect(x, 43, 1, 3);
  }
  for (let y = 0; y < 22; y++) {
    rock.fillStyle = tone(Math.floor(y / 5) % 2 ? "#d8503f" : "#f7f1e4", 0.12);
    rock.fillRect(27 - Math.floor(y / 9), 14 + y, 5 + Math.floor(y / 9) * 2, 1);
  }
  rock.fillStyle = tone("#3a3f56", 0.1);
  rock.fillRect(26, 8, 7, 2);
  rock.fillRect(26, 13, 7, 1);
  rock.fillStyle = night > 0.3 ? "#fff3b0" : tone("#bcd8e4", 0.1);
  rock.fillRect(27, 10, 5, 3);
  if (snow) snowOver(island, 1, snowColour(scene, 0.2));
  pen.drawImage(island, ix, line - 45);
  if (night > 0.3) {
    pen.fillStyle = "#fff3b01c";
    for (let i = 0; i < w; i++) pen.fillRect(ix + 26 - i, line - 34 - Math.floor(i / 14), 1, 2 + Math.floor(i / 6));
  }
  for (let y = line; y < h; y++) {
    const near = (y - line) / (h - line);
    pen.fillStyle = mix(tone("#4f9fc4", 0.35), tone("#1f5f94", 0.05), Math.round(near * 6) / 6);
    pen.fillRect(0, y, w, 1);
  }
  pen.fillStyle = mix(tone("#ffffff", 0.3), low, 0.2);
  pen.fillRect(0, line, w, 1);
  for (let i = 0; i < (w * h) / 170; i++) {
    const near = random();
    const y = Math.round(line + 2 + near ** 1.2 * (h - line - 3));
    pen.fillStyle = tone(random() < 0.35 ? "#d8f2fa" : random() < 0.5 ? "#78bfdc" : "#2a6ea4", 0.1);
    pen.fillRect(Math.floor(random() * w), y, 2 + Math.round(near * 6), 1);
  }
  const boat = (x: number, y: number, sail: string) => {
    for (let i = 0; i < 12; i++) {
      pen.fillStyle = tone(sail);
      pen.fillRect(x + 8 - Math.floor(i * 0.6), y - 15 + i, Math.floor(i * 0.6) + 1, 1);
      pen.fillStyle = tone(shade(sail, -1.2));
      pen.fillRect(x + 10, y - 13 + i, Math.floor(i * 0.45) + 1, 1);
    }
    pen.fillStyle = tone("#4a3224");
    pen.fillRect(x + 9, y - 16, 1, 15);
    pen.fillStyle = tone("#a8563a");
    pen.fillRect(x, y - 2, 19, 2);
    pen.fillStyle = tone("#7a3a2c");
    pen.fillRect(x + 2, y, 15, 2);
    if (night > 0.3) {
      pen.fillStyle = "#ffd76e";
      pen.fillRect(x + 15, y - 4, 2, 2);
    }
  };
  for (let x = Math.round(w * 0.12), i = 0; x < w; x += 210, i++) boat(x, Math.round(h * (i % 2 ? 0.66 : 0.72)), ["#fbf3e0", "#f0a860", "#e8d0d8"][i % 3]!);
}

function desert(pen: Pen, scene: Scene) {
  const { w, h, random, tone, snow } = scene;
  // Tables of rock in the distance.
  for (let x = -10; x < w; x += 70 + Math.floor(random() * 60)) {
    const [wide, high] = [34 + Math.floor(random() * 34), Math.round(h * (0.2 + random() * 0.16))];
    const base = Math.round(h * 0.68);
    const [mesa, rock] = blank(wide + 16, high);
    for (let y = 0; y < high; y++) {
      const out = y < high * 0.45 ? (y % 5 === 0 ? 1 : 0) : Math.round(((y - high * 0.45) / high) * 14);
      rock.fillStyle = tone(y % 6 < 2 ? "#c8684a" : "#d98058", 0.3);
      rock.fillRect(8 - out, y, wide + out * 2, 1);
      rock.fillStyle = tone("#a85442", 0.3);
      rock.fillRect(8 + Math.round(wide * 0.68), y, Math.round(wide * 0.32) + out, 1);
    }
    if (snow) snowOver(mesa, 1, snowColour(scene, 0.3));
    pen.drawImage(mesa, x, base - high);
  }
  const dune = (middle: number, high: number, long: number, shift: number, sand: string, far: number) => {
    const at = hills(middle, high, long, shift);
    const [lit, dark, white] = [tone(shade(sand, 1), far), tone(shade(sand, -1.2), far), snowColour(scene, far)];
    pen.drawImage(ridge(scene, at, tone(sand, far), (x, y, from) => (snow && y - from < 3 ? white : y - from < 1 ? lit : at(x + 3) > at(x - 3) && y - from < 12 ? dark : (y + Math.round(Math.sin(x / 9) * 2)) % 7 === 0 && x % 5 ? lit : null)), 0, 0);
  };
  dune(h * 0.68, h * 0.05, 44, 1, "#e8b878", 0.2);
  for (let x = 14 + Math.floor(random() * 20); x < w; x += 60 + Math.floor(random() * 70)) {
    const high = Math.round(h * (0.16 + random() * 0.1));
    const [cactus, green] = blank(17, high);
    for (const [cx, from, to] of [[7, 0, high], [1, high * 0.3, high * 0.55], [13, high * 0.18, high * 0.45]] as const) {
      green.fillStyle = tone("#4f8f5a", 0.05);
      green.fillRect(cx, Math.round(from), 3, Math.round(to - from));
      green.fillStyle = tone("#7fbf74", 0.05);
      green.fillRect(cx, Math.round(from), 1, Math.round(to - from));
    }
    green.fillStyle = tone("#4f8f5a", 0.05);
    green.fillRect(1, Math.round(high * 0.55), 7, 2);
    green.fillRect(8, Math.round(high * 0.45), 8, 2);
    if (snow) snowOver(cactus, 1, snowColour(scene));
    pen.drawImage(cactus, x, Math.round(h * 0.82) - high);
  }
  dune(h * 0.82, h * 0.05, 34, 4, "#f0c888", 0.04);
}

function space(pen: Pen, scene: Scene) {
  const { w, h, random, tone, snow } = scene;
  // Two planets. They don't follow the hour: they're far away.
  const planet = (cx: number, cy: number, r: number, colour: string, ring: boolean) => {
    const at = (x: number, y: number) => (ring ? Math.abs((x / (r * 1.9)) ** 2 + ((y + x * 0.22) / (r * 0.42)) ** 2 - 0.8) < 0.2 : false);
    for (let y = -r * 2; y <= r * 2; y++)
      for (let x = -r * 2; x <= r * 2; x++) {
        const ball = x * x + y * y < r * r;
        const front = y + x * 0.22 > 0;
        if (at(x, y) && (front || !ball)) pen.fillStyle = (x + y) % 5 ? "#e8d0a8" : "#b89870";
        else if (ball) {
          const light = (x + y * 1.3) / r + Math.sin(y / 2.2) * 0.12;
          pen.fillStyle = shade(colour, light < -0.7 ? 2 : light < 0.2 ? 0 : light < 0.9 ? -1.6 : -3.6);
        } else continue;
        pen.fillRect(Math.round(cx + x), Math.round(cy + y), 1, 1);
      }
  };
  planet(w * 0.2, h * 0.3, Math.round(h * 0.14), "#d98a5a", true);
  planet(w * 0.74, h * 0.2, Math.round(h * 0.09), "#5aa0d8", false);
  const ground = (middle: number, high: number, long: number, shift: number, far: number) => {
    const rock = "#9a96ae";
    pen.drawImage(ridge(scene, hills(middle, high, long, shift), tone(rock, far), (x, y, top) => (y - top < (snow ? 3 : 1) ? tone(snow ? "#ffffff" : "#d4d0e4", far) : (x * 11 + y * 7) % 29 === 0 ? tone("#7d7994", far) : null)), 0, 0);
  };
  ground(h * 0.72, h * 0.07, 36, 2, 0.12);
  // Domes where somebody is still up.
  for (let x = Math.round(w * 0.07); x < w; x += 170) {
    const base = Math.round(h * 0.8);
    for (let y = 0; y < 15; y++) {
      const half = Math.round(17 * Math.sqrt(1 - ((15 - y) / 15) ** 2));
      pen.fillStyle = tone("#c8d4ea");
      pen.fillRect(x + 18 - half, base - 15 + y, half * 2, 1);
      pen.fillStyle = tone("#8f9cc0");
      pen.fillRect(x + 18 + Math.round(half * 0.4), base - 15 + y, half - Math.round(half * 0.4), 1);
    }
    pen.fillStyle = "#ffdc86";
    for (const dx of [8, 16, 24]) pen.fillRect(x + dx, base - 7, 4, 4);
    pen.fillStyle = tone("#c8d4ea");
    pen.fillRect(x + 17, base - 22, 1, 8);
    pen.fillStyle = "#ff6a5a";
    pen.fillRect(x + 16, base - 24, 3, 2);
  }
  ground(h * 0.82, h * 0.03, 26, 5, 0);
  for (let i = 0; i < w / 26; i++) {
    const [x, y, r] = [Math.floor(random() * w), Math.round(h * (0.88 + random() * 0.1)), 4 + Math.floor(random() * 7)];
    pen.fillStyle = tone("#6d6984");
    pen.fillRect(x, y, r * 2, 2);
    pen.fillStyle = tone("#d4d0e4");
    pen.fillRect(x + 1, y + 2, r * 2 - 2, 1);
  }
}

const PLACES: Record<OfficeTheme["outside"], (pen: Pen, scene: Scene) => void> = { city, forest, mountains, sea, desert, space };
