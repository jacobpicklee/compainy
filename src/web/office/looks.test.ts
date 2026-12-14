import { expect, test } from "bun:test";
import { lookOf } from "./looks.ts";

// Looks come from the order of the roles, so a new role has to go last.
test("people keep the look they have", () => {
  const looks = (["pm", "architect", "senior_dev", "junior_dev", "qa", "reviewer", "infosec"] as const).map((role, spriteSeed) => lookOf({ role, spriteSeed }));
  expect(looks.map(({ hair, paint: { H, S } }) => [hair, H, S])).toEqual([
    ["bun", "#8a3b1c", "#f1c7a3"], ["crop", "#2b2730", "#e3ad84"], ["curls", "#c8642e", "#8a5a3c"], ["mop", "#a8a8b0", "#f4c79a"], ["ponytail", "#5b3a29", "#f1c7a3"],
    ["side_part", "#523210", "#e3ad84"], ["crop", "#2b2730", "#8a5a3c"],
  ]);
});

test("only the Janitor and the Coach wear something special every day", () => {
  expect((["janitor", "coach", "qa"] as const).map((role) => lookOf({ role, spriteSeed: 9 }).wears?.name)).toEqual(["cap and overalls", "red cap and whistle", undefined]);
});

test("Muse's hair is nobody else's", () => {
  expect(lookOf({ role: "muse", spriteSeed: 8 }).paint.H).toBe("#e58fc0");
});
