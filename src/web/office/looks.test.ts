import { expect, test } from "bun:test";
import { FORMER_ROLES } from "../../shared/types.ts";
import { lookOf } from "./looks.ts";

test("people keep the look they have", () => {
  const looks = ([["pm", 0], ["senior_dev", 2], ["qa", 4], ["reviewer", 5], ["uiux", 7], ["janitor", 9]] as const).map(([role, spriteSeed]) => lookOf({ role, spriteSeed }));
  expect(looks.map(({ hair, paint: { H, S } }) => [hair, H, S])).toEqual([
    ["bun", "#8a3b1c", "#f1c7a3"], ["curls", "#c8642e", "#8a5a3c"], ["ponytail", "#5b3a29", "#f1c7a3"],
    ["side_part", "#523210", "#e3ad84"], ["messy", "#1d120c", "#f4c79a"], ["crop", "#c7a34a", "#e3ad84"],
  ]);
});

test("only the Janitor wears something special every day", () => {
  expect((["janitor", "qa"] as const).map((role) => lookOf({ role, spriteSeed: 9 }).wears?.name)).toEqual(["cap and overalls", undefined]);
});

test("everybody whose job is gone looks the same", () => {
  const looks = FORMER_ROLES.map((role, spriteSeed) => lookOf({ role, spriteSeed }));
  for (const look of looks) expect(look).toEqual(looks[0]!);
  expect(looks[0]!.wears).toBeUndefined();
});
