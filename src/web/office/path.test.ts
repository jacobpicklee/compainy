import { describe, expect, test } from "bun:test";
import type { Point } from "./layout.ts";
import { Floor } from "./path.ts";

const room = { w: 200, h: 120, floor: 20 };
const steps = (from: Point, way: Point[]) => way.flatMap((to, i) => {
  const a = i ? way[i - 1]! : from;
  return Array.from({ length: 20 }, (_, n) => ({ x: a.x + ((to.x - a.x) * n) / 20, y: a.y + ((to.y - a.y) * n) / 20 }));
});

describe("walking", () => {
  test("goes straight when nothing is in the way", () => {
    expect(new Floor({ ...room, blocked: [] }).path({ x: 30, y: 60 }, { x: 150, y: 90 })).toEqual([{ x: 150, y: 90 }]);
  });

  test("goes around furniture", () => {
    const floor = new Floor({ ...room, blocked: [{ x: 90, y: 20, w: 20, h: 70 }] });
    const from = { x: 30, y: 50 }, to = { x: 170, y: 50 };
    const way = floor.path(from, to);
    expect(way.length).toBeGreaterThan(1);
    expect(way.at(-1)).toEqual(to);
    for (const step of steps(from, way)) expect(floor.isFree(step)).toBe(true);
  });

  test("keeps off the wall and away from the edges", () => {
    const floor = new Floor({ ...room, blocked: [] });
    for (const p of [{ x: 100, y: 10 }, { x: 2, y: 60 }, { x: 198, y: 60 }]) expect(floor.isFree(p)).toBe(false);
    expect(floor.isFree(floor.nearest({ x: 2, y: 2 }))).toBe(true);
    for (const share of [0, 0.5, 1]) expect(floor.isFree(floor.somewhere(share))).toBe(true);
  });

  test("knows when there's no way through", () => {
    const left = { x: 30, y: 60 }, right = { x: 170, y: 60 };
    const open = new Floor({ ...room, blocked: [{ x: 90, y: 20, w: 20, h: 60 }] });
    const shut = new Floor({ ...room, blocked: [{ x: 90, y: 0, w: 20, h: 120 }] });
    expect(open.joins([left, right])).toBe(true);
    expect(shut.joins([left, right])).toBe(false);
    expect(shut.joins([left, { x: 40, y: 90 }])).toBe(true);
    expect(shut.path(left, right)).toEqual([right]);
  });
});
