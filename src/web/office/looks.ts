// What each person looks like. Their shirt says what they do, and the rest is their own.
import type { OfficeTheme } from "../../shared/theme.ts";
import type { Role } from "../../shared/types.ts";
import { repaint, type Look, type Outfit, type Paint } from "./art/art.ts";
import { peakedCap, whistle } from "./art/coach.ts";
import { cap, overalls } from "./art/janitor.ts";
import { lightness, mix, shade, tame } from "./colour.ts";
import { worn } from "./props.ts";

const HAIRSTYLES: Look["hair"][] = ["bun", "long", "side_part", "crop", "curls", "shaggy", "messy", "mop", "ponytail"];
const HAIR = ["#8a3b1c", "#2b2730", "#1d120c", "#c8642e", "#a8a8b0", "#c7a34a", "#5b3a29", "#523210"];
const SKIN = ["#f1c7a3", "#e3ad84", "#8a5a3c", "#f4c79a", "#c98d62"];
const ROLES: Role[] = ["pm", "architect", "senior_dev", "junior_dev", "qa", "reviewer", "infosec", "uiux", "muse", "janitor", "coach"];
const CLOTHES: Record<Role, [shirt: string, trousers: string, dyed?: string]> = {
  pm: ["#b8436f", "#3a2b3d"],
  architect: ["#3f74b8", "#2a334a"],
  senior_dev: ["#4a8a43", "#3d3a30"],
  junior_dev: ["#d09a35", "#33415c"],
  qa: ["#8461bd", "#2e2a40"],
  reviewer: ["#2f9a94", "#2c3b40"],
  infosec: ["#2b3350", "#1b1f2e"],
  uiux: ["#cf5f3a", "#3a2f3f"],
  muse: ["#b9a0ea", "#46508a", "#e58fc0"],
  janitor: ["#d8cba6", "#4f7ab8"],
  coach: ["#e9ebf0", "#a8323a"],
};
/** What some wear at any time of the year. */
export const UNIFORMS = {
  janitor: { name: "cap and overalls", hat: worn(cap), overalls: worn(overalls) },
  coach: { name: "red cap and whistle", hat: worn(peakedCap), overalls: worn(whistle) },
} satisfies Partial<Record<Role, Outfit>>;

/** Each role picks from two hairstyles, so that few colleagues have the same. */
export function lookOf({ role, spriteSeed }: { role: Role; spriteSeed: number }): Look {
  const seed = Math.abs(Math.trunc(spriteSeed));
  const place = ROLES.indexOf(role);
  const [shirt, trousers, dyed] = CLOTHES[role];
  const wears = role === "janitor" || role === "coach" ? UNIFORMS[role] : undefined;
  return {
    // Short enough for a cap.
    hair: wears ? "crop" : HAIRSTYLES[(place * 2 + (seed % 2)) % HAIRSTYLES.length]!,
    paint: { B: shirt, H: dyed ?? HAIR[(place + (seed >> 1)) % HAIR.length]!, S: SKIN[(place + (seed >> 2)) % SKIN.length]!, P: trousers },
    wears,
  };
}

// ---- The office ------------------------------------------------------------

/** A theme's colours, made fit for walls and furniture: people have to stand out, whatever somebody thought of. */
export interface Style {
  wall: OfficeTheme["wall"];
  floor: OfficeTheme["floor"];
  outside: OfficeTheme["outside"];
  wallColour: string;
  floorColour: string;
  rug: string;
  rugEdge: string;
  wood: string;
  sign: string;
  /** For everything made of wood, and for couches. */
  woodPaint?: Paint;
  clothPaint?: Paint;
  /** For what's drawn in the theme's own colour at Christmas. */
  accent: string;
}

export const PLAIN: Style = {
  wall: "plain", floor: "planks", outside: "city",
  wallColour: "#35354c", floorColour: "#a2734c", rug: "#7c2a35", rugEdge: "#c8a04c", wood: "#8b5a2b", sign: "#ffd98a", accent: "#ffd24a",
};

const styles = new WeakMap<OfficeTheme, Style>();
export function styleOf(theme: OfficeTheme | null): Style {
  if (!theme) return PLAIN;
  let style = styles.get(theme);
  if (!style) {
    const { colours, wall, floor, outside } = theme;
    const wood = tame(colours.wood, 0.36, 0.78, 0.14);
    const wallColour = tame(colours.wall, 0.3, 0.9, 0.11);
    let floorColour = tame(colours.floor, 0.42, 0.8, 0.1);
    // A floor that looks like the wall makes the room flat.
    if (Math.abs(lightness(floorColour) - lightness(wallColour)) < 0.07) floorColour = shade(floorColour, lightness(floorColour) > 0.6 ? -1.2 : 1.2);
    const sign = tame(colours.sign, 0.74, 0.95, 0.17);
    styles.set(theme, (style = {
      wall, floor, outside, wallColour, floorColour, wood, sign,
      rug: tame(colours.rug, 0.3, 0.8, 0.15), rugEdge: tame(colours.rugEdge, 0.35, 0.93, 0.17),
      woodPaint: repaint("DdOσωψ", wood), clothPaint: repaint("CGΛΩ", tame(colours.cloth, 0.36, 0.82, 0.14)), accent: mix(sign, "#ffffff", 0.1),
    }));
  }
  return style;
}

const WOODEN = new Set(["desk", "desk_north", "bookshelf", "pantry", "pantry_small", "meeting_table", "side_table", "fish_tank"]);
export const paintFor = (art: string, { woodPaint, clothPaint }: Style): Paint | undefined => (WOODEN.has(art) ? woodPaint : art.startsWith("meeting_sofa") ? clothPaint : undefined);

/** The animals of an office without a theme. */
const PETS: { kind: "cat" | "dog"; name: string | null; coat: string | null }[] = [{ kind: "cat", name: null, coat: null }, { kind: "dog", name: null, coat: null }];
export const petsOf = (theme: OfficeTheme | null) => theme?.pets ?? PETS;

const coats = new Map<string, Paint>();
export function coatOf(kind: "cat" | "dog", coat: string | null): Paint | undefined {
  if (!coat) return undefined;
  let paint = coats.get(kind + coat);
  if (!paint) {
    const fur = tame(coat, 0.36, 0.92, 0.15);
    coats.set(kind + coat, (paint = kind === "cat" ? { t: fur, u: shade(fur, -5) } : { x: fur, z: shade(fur, -4) }));
  }
  return paint;
}
