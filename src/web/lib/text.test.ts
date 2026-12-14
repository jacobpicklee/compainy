import { expect, test } from "bun:test";
import { gist, size } from "./text.ts";

test("sizes are short", () => {
  expect([0, 400_000, 1_000_000, 320_400_000, 999_600_000, 1_440_000_000, 20_000_000_000, 123_456_000_000].map(size)).toEqual([
    "less than 1 MB", "less than 1 MB", "1 MB", "320 MB", "1 GB", "1.4 GB", "20 GB", "123.5 GB",
  ]);
});

test("a note says the idea's summary, or the start of an older one's body without Markdown", () => {
  expect(gist({ summary: "Short.", body: "Long." })).toBe("Short.");
  expect(gist({ body: "## Why\n\nOpen `src/my_dates.ts`, it's **all** _you_ need.\n\n- [ ] One\n2. [Two](https://x.y)\n\n```ts\nconst a = 1;\n```\n> Three" })).toBe("Why Open src/my_dates.ts, it's all you need. One Two Three");
  expect(gist({ body: "" })).toBe("");
});

test("it's cut after a sentence, or else after a word", () => {
  const word = "leaf ".repeat(40);
  expect(gist({ body: `It costs 3.5 cups. Really? ${word}` })).toBe("It costs 3.5 cups. Really?");
  expect(gist({ body: `${"x".repeat(139)}. Next` })).toBe(`${"x".repeat(139)}.`);
  expect(gist({ body: word })).toBe(`${"leaf ".repeat(27)}leaf…`);
  expect(gist({ body: `${"x".repeat(130)}, ${word}` })).toBe(`${"x".repeat(130)}, leaf…`);
  expect(gist({ body: "x".repeat(200) })).toBe(`${"x".repeat(140)}…`);
});
