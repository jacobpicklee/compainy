import { expect, test } from "bun:test";
import { size } from "./text.ts";

test("sizes are short", () => {
  expect([0, 400_000, 1_000_000, 320_400_000, 999_600_000, 1_440_000_000, 20_000_000_000, 123_456_000_000].map(size)).toEqual([
    "less than 1 MB", "less than 1 MB", "1 MB", "320 MB", "1 GB", "1.4 GB", "20 GB", "123.5 GB",
  ]);
});
