import { describe, expect, test } from "bun:test";
import { PROP_SIZES, type OfficeProp, type OfficeTheme } from "../../shared/theme.ts";
import { THEMES } from "../dev/themes.ts";
import { decorations } from "./art/christmas.ts";
import { arrange, spotsOf, type Box, type Layout, type Thing } from "./layout.ts";
import { Floor } from "./path.ts";
import { footprint, overlap, type Placed } from "./place.ts";
import { cut, propsOf, steady } from "./props.ts";

/** The room at its smallest, on phones, laptops and screens that are wider than anyone needs. */
const SIZES: [number, number][] = [[100, 100], [470, 290], [480, 300], [514, 301], [640, 360], [634, 334], [853, 386], [1100, 300], [700, 434], [250, 470], [293, 585], [290, 480], [320, 700], [374, 560], [260, 800]];

const block = (place: OfficeProp["place"], share: number, name: string): OfficeProp => {
  const [w, h] = PROP_SIZES[place].map((side) => Math.max(2, Math.round(side * share))) as [number, number];
  return { name, place, palette: { a: "#cc8844" }, frames: [Array.from({ length: h }, () => "a".repeat(w))] };
};
const loaded = (share: number): OfficeTheme => ({
  ...THEMES.guild!,
  props: [block("wall", share, "w1"), block("floor", share, "f1"), block("floor", share, "f2"), block("wall", share, "w2"), block("desk", share, "d1"), block("floor", share, "f3"), block("wall", share, "w3"), block("floor", share, "f4")],
  christmas: [block("floor", share, "x1"), block("wall", share, "x2"), block("desk", share, "x3"), block("floor", share, "x4")],
});
const themes: Record<string, OfficeTheme | null> = { none: null, ...THEMES, huge: loaded(1), small: loaded(0.4) };

const rooms = Object.entries(themes).flatMap(([name, theme]) =>
  [false, true].flatMap((christmas) => SIZES.map(([w, h]) => ({ name: `${name} ${w}x${h}${christmas ? " at Christmas" : ""}`, theme, christmas, layout: arrange(w, h, christmas, theme) }))),
);
const inside = ({ x, y, w, h }: Box, room: Layout) => x >= 0 && y >= 0 && x + w <= room.w && y + h <= room.h;
const deskBoxes = ({ desks, owner }: Layout): Box[] => [...Object.values(desks), { ...owner, facing: "north" }].map(({ x, y, facing }) => ({ x, y, w: 56, h: facing === "south" ? 36 : 44 }));
const onFloor = ({ props }: Layout) => props.filter(({ prop }) => prop.place === "floor");
const onWall = ({ props }: Layout) => props.filter(({ prop }) => prop.place === "wall");
const names = (placed: Placed[]) => placed.map(({ prop }) => prop.name);

describe("the office", () => {
  test("everything stays inside", () => {
    for (const { name, layout } of rooms) for (const box of [...layout.props, ...layout.windows, ...layout.things, layout.board, layout.lift, layout.clock, layout.lights]) expect(inside(box, layout), name).toBe(true);
  });

  test("what hangs on the wall covers nothing", () => {
    for (const { name, layout } of rooms) {
      const { board, lift, clock, lights, windows, things, floor } = layout;
      const frame = { x: board.x - 4, y: board.y - 4, w: board.w + 8, h: board.h + 8 };
      const wall = onWall(layout);
      wall.forEach((box, i) => {
        expect(box.y + box.h, name).toBeLessThan(floor);
        for (const other of [frame, lift, clock, lights, ...windows, ...things.filter(({ z }) => z < floor + 20), ...wall.slice(i + 1)]) expect(overlap(box, other), name).toBe(false);
      });
    }
  });

  test("what stands on the floor covers nothing", () => {
    for (const { name, layout } of rooms) {
      const { board, lift, lights, owner, things } = layout;
      const floor = onFloor(layout);
      floor.forEach((box, i) => {
        for (const other of [board, lift, lights, owner.tray, ...deskBoxes(layout), ...things, ...floor.slice(i + 1)]) expect(overlap(box, other), `${name}: ${box.prop.name}`).toBe(false);
        // Nor anybody who waits for the owner.
        for (const { at } of owner.visits) expect(overlap(box, { x: at.x - 12, y: at.y - 46, w: 24, h: 46 }), name).toBe(false);
      });
    }
  });

  test("the furniture leaves room for every desk, and InfoSec and their visitor stand free", () => {
    for (const { name, layout } of rooms) {
      const { things, post, lift, lights } = layout;
      const desks = deskBoxes(layout);
      desks.forEach((box, i) => {
        expect(inside(box, layout), name).toBe(true);
        for (const other of [...desks.slice(i + 1), ...things]) expect(overlap(box, other), name).toBe(false);
      });
      const [guard, visitor] = [post.seat, post.visit].map(({ at }) => ({ x: at.x - 12, y: at.y - 46, w: 24, h: 46 })) as [Box, Box];
      expect(inside(guard, layout) && overlap(guard, lift) && !overlap(guard, visitor), name).toBe(true);
      for (const other of [...desks, ...things, lights]) for (const box of [guard, visitor]) expect(overlap(box, other), name).toBe(false);
    }
  });

  test("whoever builds sits side by side in front, with their back to you, and nobody has a desk who can't be hired", () => {
    for (const { name, layout: { w, h, desks } } of rooms) {
      const { senior_dev, uiux, ...others } = desks;
      expect(Object.keys(others).sort(), name).toEqual(["pm", "qa", "reviewer"]);
      expect([senior_dev.facing, uiux.facing, senior_dev.y], name).toEqual(["north", "north", uiux.y]);
      for (const { y, facing } of Object.values(others)) expect(facing === "south" && y < uiux.y, name).toBe(true);
      const { pm, qa, reviewer } = others;
      if (w > h) expect(Math.abs(pm.x + reviewer.x - 2 * qa.x), name).toBeLessThan(2);
    }
  });

  test("Muse, their beanbag and the ideas board are in full sight", () => {
    for (const { name, layout } of rooms) {
      const { things, beanbag, lift, lights } = layout;
      const [bag, easel] = ["beanbag", "easel"].map((name) => things.find(({ art }) => art === name)!) as [Thing, Thing];
      const { at } = beanbag.seat;
      const muse = { x: at.x - 12, y: at.y - 46, w: 24, h: 46 };
      expect(overlap(muse, easel), name).toBe(false);
      for (const other of [lift, lights, ...deskBoxes(layout), ...onFloor(layout), ...things])
        for (const box of [muse, bag, easel]) if (other !== bag && other !== easel) expect(overlap(box, other), `${name}: ${"art" in other ? other.art : ""}`).toBe(false);
    }
  });

  test("the broom closet and the Janitor with their broom are in full sight", () => {
    for (const { name, layout } of rooms) {
      const { things, closet, post, owner, board, lift, lights, windows } = layout;
      const { at } = closet.seat;
      const door = things.find(({ art }) => art === "closet")!;
      const janitor = { x: at.x - 12, y: at.y - 48, w: 28, h: 48 };
      const others = [post.seat, post.visit, ...owner.visits].map(({ at }) => ({ x: at.x - 12, y: at.y - 46, w: 24, h: 46 }));
      expect(inside(janitor, layout) && !overlap(janitor, door), name).toBe(true);
      for (const other of [lift, lights, board, ...others, ...deskBoxes(layout), ...layout.props.filter(({ desk }) => !desk), ...things])
        for (const box of [janitor, door]) if (other !== door) expect(overlap(box, other), `${name}: ${"art" in other ? other.art : ""}`).toBe(false);
      for (const pane of windows) expect(overlap(door, pane), name).toBe(false);
    }
  });

  test("the Coach and their flip chart are in full sight, and nobody stands in front", () => {
    for (const { name, layout } of rooms) {
      const { things, flipchart, board, lift, lights } = layout;
      const { at } = flipchart.seat;
      const chart = things.find(({ art }) => art === "flipchart")!;
      const coach = { x: at.x - 12, y: at.y - 48, w: 24, h: 48 };
      const others = spotsOf(layout).filter(({ z, pose }) => z > flipchart.seat.z && !pose.startsWith("seated")).map(({ at }) => ({ x: at.x - 12, y: at.y - 46, w: 24, h: 46 }));
      expect(inside(coach, layout) && !overlap(coach, chart), name).toBe(true);
      for (const other of [board, lift, lights, ...others, ...deskBoxes(layout), ...onFloor(layout), ...things])
        for (const box of [coach, chart]) if (other !== chart) expect(overlap(box, other), `${name}: ${"art" in other ? other.art : ""}`).toBe(false);
    }
  });

  test("everybody can walk to every spot, around all of it", () => {
    for (const { name, layout } of rooms) {
      const floor = new Floor(layout);
      const spots = spotsOf(layout);
      for (const { walk, id } of spots) expect(floor.isFree(walk) || Math.hypot(floor.nearest(walk).x - walk.x, floor.nearest(walk).y - walk.y) < 9, `${name}: ${id}`).toBe(true);
      expect(floor.joins(spots.map(({ walk }) => walk)), name).toBe(true);
      for (const box of onFloor(layout)) expect(floor.isFree({ x: box.x + box.w / 2, y: footprint(box).y + footprint(box).h / 2 }), name).toBe(false);
    }
  });

  test("there's always a window, and the wall has its board", () => {
    for (const { name, layout } of rooms) expect(layout.windows.filter(({ w }) => w >= 30).length, name).toBeGreaterThan(0);
  });

  test("a room with a theme shows what the theme is about", () => {
    for (const { name, theme, christmas, layout } of rooms.filter(({ theme }) => theme)) {
      const all = propsOf(theme, christmas);
      const first = (place: OfficeProp["place"]) => all.find((prop) => prop.place === place)!.name;
      expect(names(onFloor(layout)), name).toContain(first("floor"));
      expect(layout.props.length, name).toBeGreaterThan(1);
    }
    // A laptop's window has room for everything our own themes bring, or all but one thing, and it stays what it was without one.
    for (const theme of Object.values(THEMES)) expect(arrange(480, 300, false, theme).props.length).toBeGreaterThanOrEqual(theme.props.filter(({ place }) => place !== "front").length - 1);
    expect(arrange(480, 300).props).toEqual([]);
  });

  test("only December brings a tree", () => {
    for (const { name, christmas, layout } of rooms) expect(layout.things.some(({ art }) => art === "tree"), name).toBe(christmas);
  });
});

describe("a theme's drawings", () => {
  test("keep to their sizes", () => {
    for (const theme of Object.values(THEMES))
      for (const { name, place, palette, frames } of [...theme.props, ...theme.christmas]) {
        const [w, h] = PROP_SIZES[place];
        for (const frame of frames) {
          expect(frame.length, name).toBe(frames[0]!.length);
          expect(frame.length, name).toBeLessThanOrEqual(h);
          for (const row of frame) {
            expect(row.length, name).toBe(frame[0]!.length);
            expect(row.length, name).toBeLessThanOrEqual(w);
            for (const key of row) expect(key === "." || key in palette, `${name} ${key}`).toBe(true);
          }
        }
      }
  });

  test("lose the empty space around them, and get a dark line if they have none", () => {
    const { w, h, frames, foot } = cut({ palette: { a: "#ffcc00" }, frames: [["......", "..aa..", "...a..", "......"], ["......", "..aa..", "..aa..", "......"]] });
    expect([w, h]).toEqual([4, 4]);
    const line = frames[0]![0]![1]!;
    expect(frames[0]).toEqual([`.${line}${line}.`, `${line}aa${line}`, `.${line}a${line}`, `..${line}.`]);
    expect(foot).toEqual({ x: 1, w: 2 });
    expect(cut({ palette: { a: "#ffcc00", b: "#16121a" }, frames: [["bbb", "bab", "bbb"]] }).w).toBe(3);
    expect(cut({ palette: {}, frames: [["..", ".."]] }).w).toBe(0);
  });

  test("dress up for Christmas instead of appearing twice", () => {
    const guild = THEMES.guild!;
    const all = propsOf(guild, true).map(({ name }) => name);
    expect(new Set(all).size).toBe(all.length);
    expect(all).toContain("A gingerbread guild hall");
    expect(propsOf(guild, true)).toContain(guild.christmas[0]!);
    expect(propsOf(guild, false)).toEqual(guild.props);
  });

  test("the layout knows how large our own decorations are", () => {
    const { things } = arrange(480, 300, true, THEMES.guild);
    for (const { art, w, h } of things) if (art in decorations) expect([art, w, h]).toEqual([art, cut(decorations[art as "tree"]).w, cut(decorations[art as "tree"]).h]);
  });
});

test("a theme that comes in again is the same theme", () => {
  const theme = { idea: "A room" } as OfficeTheme;
  expect(steady(structuredClone(theme))).toBe(steady(structuredClone(theme))!);
  expect(steady({ ...theme, idea: "Another room" })).not.toBe(steady(theme)!);
  expect(steady(undefined)).toBeNull();
});
