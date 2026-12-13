import { expect, test } from "bun:test";
import type { Agent, Company } from "../../shared/types.ts";
import { faceOf } from "./face.ts";
import { channelName, pieces, toDiscord } from "./text.ts";

test("turns what Discord doesn't know into something it does", () => {
  expect(toDiscord("#### Small\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n- [x] Done\n- [ ] Open")).toBe("**Small**\n\n```\n| a | b |\n|---|---|\n| 1 | 2 |\n```\n\n- ☑ Done\n- ☐ Open");
  expect(toDiscord("```md\n#### Kept\n| a |\n```")).toBe("```md\n#### Kept\n| a |\n```");
});

test("long texts are cut between paragraphs, and code stays code", () => {
  const words = Array.from({ length: 12 }, (_, i) => `${i} ${"word ".repeat(60).trim()}`);
  const parts = pieces(words.join("\n\n"));
  expect(parts.length).toBeGreaterThan(1);
  for (const part of parts) expect(part.length).toBeLessThanOrEqual(2000);
  expect(parts.join("\n\n")).toBe(words.join("\n\n"));

  const code = pieces(`Look:\n\n\`\`\`ts\n${"const a = 1;\n".repeat(300)}\`\`\`\n\nThat's it.`);
  for (const part of code) {
    expect(part.length).toBeLessThanOrEqual(2000);
    expect(part.match(/^```/gm)!.length % 2).toBe(0);
  }
  expect(code[1]).toStartWith("```ts\n");
  expect(code.at(-1)).toEndWith("That's it.");
  expect(pieces("x".repeat(50_000)).at(-1)).toContain("on the website");
  expect(pieces("")).toEqual([]);
});

test("names channels after companies", () => {
  expect(["Kitty Co.", "Café & Söhne", "!!!"].map(channelName)).toEqual(["kitty-co", "cafe-sohne", "company"]);
});

test("draws a face", () => {
  const agent = { role: "pm", spriteSeed: 7 } as Agent;
  const [plain, festive] = [false, true].map((christmas) => faceOf(agent, { theme: null } as Company, christmas));
  expect(plain!.subarray(1, 4).toString()).toBe("PNG");
  expect(plain!.equals(festive!)).toBe(false);
});
