// Shades that stay in tune: steps and mixes go through OKLab, where equal steps look equal.

type Lab = [l: number, a: number, b: number];

const toLinear = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c: number) => (c <= 0.0031308 ? c * 12.92 : 1.055 * c ** (1 / 2.4) - 0.055);

function toLab(hex: string): Lab {
  const value = parseInt(hex.slice(1), 16);
  const [r, g, b] = [value >> 16, (value >> 8) & 255, value & 255].map((c) => toLinear(c / 255)) as Lab;
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromLab([lightness, a, b]: Lab): string {
  const l = (lightness + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (lightness - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (lightness - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const channels = [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ].map((c) => Math.round(Math.min(1, Math.max(0, fromLinear(Math.max(0, c)))) * 255));
  return `#${channels.map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

/** Steps lighter and warmer, or with a negative level darker and cooler. */
export function shade(hex: string, level: number): string {
  if (level === 0) return hex;
  const [l, a, b] = toLab(hex);
  const steps = Math.abs(level);
  const keep = 0.9 ** steps;
  const hue = ((level > 0 ? 80 : 280) * Math.PI) / 180;
  return fromLab([level > 0 ? 1 - (1 - l) * keep : l * keep, a + 0.006 * steps * Math.cos(hue), b + 0.006 * steps * Math.sin(hue)]);
}

/** `share` of the way from one colour to the other. */
export function mix(from: string, to: string, share: number): string {
  const [a, b] = [toLab(from), toLab(to)];
  return fromLab(a.map((value, i) => value + (b[i]! - value) * share) as Lab);
}

/** How light a colour looks, from 0 to 1. */
export const lightness = (hex: string) => toLab(hex)[0];

/** Makes a colour that somebody else picked fit for a large surface: not too dark, light or bright. */
export function tame(hex: string, darkest: number, lightest: number, brightest = 0.13): string {
  const [l, a, b] = toLab(hex);
  const share = Math.min(1, brightest / Math.max(Math.hypot(a, b), 0.0001));
  return fromLab([Math.min(lightest, Math.max(darkest, l)), a * share, b * share]);
}

/** As far from `base` as `other` is from `from`. */
export function follow(base: string, from: string, other: string): string {
  const [x, y, z] = [toLab(base), toLab(from), toLab(other)];
  return fromLab([Math.min(0.97, Math.max(0.12, x[0] + z[0] - y[0])), x[1] + (z[1] - y[1]) * 0.6, x[2] + (z[2] - y[2]) * 0.6]);
}
