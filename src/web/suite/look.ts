// Who sits at the desk in the suite: the owner, as they picked themselves at the mirror.
import type { OwnerLook } from "../../shared/types.ts";
import type { OfficeTheme } from "../../shared/theme.ts";
import { rows } from "../office/art/christmas.ts";
import type { Look } from "../office/art/art.ts";
import { santa } from "../office/christmas.ts";
import { HAIR, SKIN } from "../office/looks.ts";
import { worn } from "../office/props.ts";

export const SUITS = ["#34436e", "#3a3a48", "#7d2f45", "#2f6150", "#7a5fa8", "#c76a8c"];
export const HAIR_COLOURS = [...HAIR, "#e8d9a0", "#d86a9a"];
export const SKINS = [...SKIN, "#5e3a26"];
export const FIRST_LOOK: OwnerLook = { hair: "messy", hairColour: "#5b3a29", skin: "#e3ad84", suit: SUITS[0]! };

/** A white shirt and a pink bow tie between the lapels. The rest of the shirt is the jacket. */
const blazer = worn({
  palette: { a: "#ffffff", b: "#d9dcea", c: "#e8668a", d: "#a83a5e", e: "#16121a", g: "#f4d98a" },
  frames: [rows(`
    ...eaaaaaae...
    ...eccddcce...
    ...eccddcce...
    ....eaaaae....
    ....eaabae....
    .....eaae.....
    .....eabe.....
    ......ee......
    ......eg......
    ......e.......
    ......eg......
    ......e.......
  `)],
});

const looks = new Map<string, Look>();
export function lookOfOwner(owner: OwnerLook = FIRST_LOOK, christmas = false): Look {
  const { hair, hairColour, skin, suit } = owner;
  const key = `${hair} ${hairColour} ${skin} ${suit} ${christmas}`;
  let look = looks.get(key);
  if (!look) {
    looks.set(key, (look = {
      hair, paint: { B: suit, H: hairColour, S: skin, P: "#2a2836" },
      wears: christmas ? { name: "blazer and santa", overalls: blazer, hat: santa } : { name: "blazer", overalls: blazer },
    }));
  }
  return look;
}

/** The colours of the suite, also for its windows on the street. */
export const SUITE_THEME: OfficeTheme = {
  idea: "An executive suite that belongs to its cats",
  colours: { wall: "#eab9b6", floor: "#c98f63", rug: "#c2557c", rugEdge: "#f6dc95", wood: "#9a5f45", cloth: "#d9789a", sign: "#ffd98a" },
  wall: "stripes", floor: "planks", outside: "city", pets: [], props: [], christmas: [],
};

/** Who really runs the place. The first one carries the mail. */
export const CATS = [
  { name: "Waffles", coat: "#d68a4a", about: "who carries the mail" },
  { name: "Mochi", coat: "#efe3cf", about: "asleep on the paperwork, most days" },
  { name: "Pepper", coat: "#4b475c", about: "who watches everything from above" },
  { name: "Duchess", coat: "#a3a9ba", about: "whose couch it is" },
  { name: "Bean", coat: "#8a5f46", about: "who is very interested in the fish" },
  { name: "Biscuit", coat: "#e2bd84", about: "expert in cushions" },
] as const;
