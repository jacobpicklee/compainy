import { expect, test } from "bun:test";
import { scrollFor } from "./keyboard.ts";

test("the button that sends stays above the keyboard, but never at the cost of the field", () => {
  const view = { top: 60, bottom: 400 };
  expect(scrollFor({ top: 100, bottom: 180 }, 240, view)).toBe(0);
  expect(scrollFor({ top: 300, bottom: 380 }, 440, view)).toBe(52);
  expect(scrollFor({ top: 100, bottom: 700 }, 760, view)).toBe(28);
  expect(scrollFor({ top: 20, bottom: 100 }, 160, view)).toBe(-52);
});
