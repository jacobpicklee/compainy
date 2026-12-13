import { expect, test } from "bun:test";
import type { OfficeProp } from "../shared/theme.ts";
import { THEMES } from "../web/dev/themes.ts";
import { EXAMPLE_THEME } from "./example-theme.ts";
import { checkTheme, parseTheme } from "./theme.ts";

const block = (w: number, h: number, key = "a"): string[] => Array<string>(h).fill(key.repeat(w));
const box = (more: Partial<OfficeProp> = {}): OfficeProp => ({ name: "A box", place: "wall", palette: { a: "#112233" }, frames: [block(8, 6)], ...more });
const theme = (more: Record<string, unknown> = {}) => ({ ...EXAMPLE_THEME, props: [box(), box({ place: "floor" }), box()], christmas: [], ...more });
/** What's wrong when the second prop is this one. */
const problems = (more: Partial<OfficeProp>) => checkTheme(theme({ props: [box({ place: "floor" }), box(more), box()] })).problems;

test("the example is a theme, unchanged by the check", () => {
  expect(checkTheme(EXAMPLE_THEME)).toEqual({ value: EXAMPLE_THEME, problems: null });
  expect(EXAMPLE_THEME.props.map(({ place }) => place)).toContain("front");
  expect(parseTheme(theme()).props).toHaveLength(3);
});

test("a row of the wrong length is named, with both lengths, even when it's the first one", () => {
  const rows = block(8, 6);
  rows[0] = "aaaaaa";
  rows[4] = "aaaaaaaaa";
  expect(problems({ frames: [block(8, 6), rows] })).toEqual([
    'Prop 2 ("A box"), frame 2, row 1 has 6 characters instead of 8 (2 too few): "aaaaaa"',
    'Prop 2 ("A box"), frame 2, row 5 has 9 characters instead of 8 (1 too many): "aaaaaaaaa"',
  ]);
});

test("every other mistake in a drawing says what to do", () => {
  const many = Object.fromEntries([..."abcdefghijklmnopqrstuvwxyzABCDEFG"].map((key) => [key, "#112233"]));
  const cases: [Partial<OfficeProp>, string][] = [
    [{ frames: [block(8, 6), block(8, 7)] }, "frame 2 has 7 rows, but frame 1 has 6"],
    [{ frames: [[...block(8, 5), "aaaxaaxa"]] }, 'row 6 uses "x", which isn\'t in the palette'],
    [{ frames: [block(8, 6), block(8, 6, ".")] }, "frame 2 is empty"],
    [{ frames: [block(5, 6)] }, "at least 6 by 6"],
    [{ frames: [block(41, 33)] }, 'is 41 wide and 33 high. With place "wall" it can be at most 40 wide and 32 high'],
    [{ place: "desk", frames: [block(15, 10)] }, "at most 14 wide and 16 high"],
    [{ frames: Array(5).fill(block(8, 6)) }, "frames"],
    [{ frames: [] }, "frames"],
    [{ palette: many }, "has 33 colours. Use at most 32"],
    [{ palette: { a: "#112233", ".": "#112233" } }, '"." is always see-through'],
    [{ palette: { a: "#112233", bb: "#112233" } }, '"bb" has to be a single visible character'],
    [{ palette: { a: "#112233", " ": "#112233" } }, "single visible character"],
    [{ palette: { a: "red" } }, 'palette, a: "red" isn\'t a colour. Write it like "#3f6b4a".'],
    [{ name: "x".repeat(51) }, "name"],
    [{ place: "roof" as never }, "place"],
  ];
  for (const [more, text] of cases) {
    const found = problems(more);
    expect(found?.join("\n")).toContain(text);
    expect(found!.every((line) => line.startsWith("Prop 2 ("))).toBe(true);
  }
  // A broken drawing doesn't fill the agent's screen.
  expect(problems({ frames: [block(40, 32).map((row, i) => row.slice(i))] })!.length).toBeLessThan(15);
});

test("mistakes in several places are all reported at once", () => {
  const bad = theme({
    colours: { ...EXAMPLE_THEME.colours, wall: "green" },
    pets: [],
    props: [box(), box({ frames: [["aaaaaaaa", ...block(7, 6)]] }), box()],
    christmas: [box({ palette: {} })],
    extra: 1,
  });
  const text = checkTheme(bad).problems!.join("\n");
  for (const part of ['colours, wall: "green"', "pets", "Prop 2", "Christmas prop 1", 'at least one needs the place "floor"', "extra"]) expect(text).toContain(part);
  expect(() => parseTheme(bad)).toThrow("colours, wall");
});

test("the limits on numbers of things, and values of the wrong kind", () => {
  const pet = EXAMPLE_THEME.pets[0]!;
  const floor = box({ place: "floor" });
  for (const more of [
    { pets: Array(4).fill(pet) },
    { pets: [{ ...pet, kind: "parrot" }] },
    { props: [box(), floor] },
    { props: [floor, ...Array(8).fill(box())] },
    { christmas: Array(5).fill(box()) },
    { idea: "x".repeat(101) },
    { idea: "two\nlines" },
    { wall: "glass" },
    { props: "none" },
    { christmas: undefined },
    { props: [null, 3, box(), floor] },
  ]) {
    expect(checkTheme(theme(more)).problems?.length).toBeGreaterThan(0);
  }
  for (const value of [null, undefined, 3, "theme", []]) expect(checkTheme(value).problems?.length).toBeGreaterThan(0);
});

test("the sample offices could be anyone's", () => {
  for (const sample of Object.values(THEMES)) expect(checkTheme(sample)).toEqual({ value: sample, problems: null });
});
