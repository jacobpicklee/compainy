// What each person looks like. Their shirt says what they do, and the rest is their own.
import type { Role } from "../../shared/types.ts";
import type { Look } from "./art/art.ts";

const HAIRSTYLES: Look["hair"][] = ["bun", "long", "side_part", "crop", "curls", "shaggy", "messy", "mop", "ponytail"];
const HAIR = ["#8a3b1c", "#2b2730", "#1d120c", "#c8642e", "#a8a8b0", "#c7a34a", "#5b3a29", "#523210"];
const SKIN = ["#f1c7a3", "#e3ad84", "#8a5a3c", "#f4c79a", "#c98d62"];
const ROLES: Role[] = ["pm", "architect", "senior_dev", "junior_dev", "qa"];
const CLOTHES: Record<Role, [shirt: string, trousers: string]> = {
  pm: ["#b8436f", "#3a2b3d"],
  architect: ["#3f74b8", "#2a334a"],
  senior_dev: ["#4a8a43", "#3d3a30"],
  junior_dev: ["#d09a35", "#33415c"],
  qa: ["#8461bd", "#2e2a40"],
};

/** Colleagues get different hairstyles, whatever their seeds are. */
export function lookOf({ role, spriteSeed }: { role: Role; spriteSeed: number }): Look {
  const seed = Math.abs(Math.trunc(spriteSeed));
  const place = ROLES.indexOf(role);
  const [shirt, trousers] = CLOTHES[role];
  return {
    hair: HAIRSTYLES[(place * 2 + (seed % 2)) % HAIRSTYLES.length]!,
    paint: { B: shirt, H: HAIR[(place + (seed >> 1)) % HAIR.length]!, S: SKIN[(place + (seed >> 2)) % SKIN.length]!, P: trousers },
  };
}
