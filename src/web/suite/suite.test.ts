import { expect, test } from "bun:test";
import { Floor } from "../office/path.ts";
import { Cats, HOP_MS } from "./cats.ts";
import { deliver } from "./deliver.ts";
import { arrange, slotAt } from "./layout.ts";
import { CATS } from "./look.ts";

const SIZES = [[470, 270], [638, 289], [900, 280], [250, 470], [260, 563]] as const;

test("everybody can walk everywhere, in a room of any size", () => {
  for (const [w, h] of SIZES)
    for (const christmas of [false, true]) {
      const layout = arrange(w, h, 3, christmas);
      const points = [layout.pickup, layout.chute, ...layout.perches.map(({ walk }) => walk)];
      for (const { x, y } of points) expect(x > 0 && x < layout.w && y > layout.floor && y < layout.h).toBe(true);
      expect(new Floor(layout).joins(points)).toBe(true);
      expect(layout.perches.length).toBeGreaterThanOrEqual(CATS.length);
    }
});

test("every company has a slot on the wall, or shares the last one", () => {
  for (const [w, h] of SIZES)
    for (const companies of [0, 1, 4, 5, 6, 20]) {
      const layout = arrange(w, h, companies, false);
      const rows = layout.shown + (layout.shown < companies ? 1 : 0);
      expect(rows).toBeGreaterThan(companies ? 0 : -1);
      if (rows) {
        const last = slotAt(layout, rows - 1);
        expect(last.y + last.h).toBeLessThanOrEqual(layout.slots.y + layout.slots.h);
      }
      expect(layout.slots.y + layout.slots.h).toBeLessThan(layout.floor);
    }
});

test("the mail cat takes a card from the desk to the pipe, wherever it was", () => {
  for (const [w, h] of SIZES)
    for (const start of [10, 200_000, 200_000 + HOP_MS / 2]) {
      const layout = arrange(w, h, 2, false);
      let now = 0;
      const cats = new Cats(layout, CATS.length, now, false, () => 0.3);
      const run = (until: () => boolean, most: number) => {
        for (const end = now + most; now < end && !until(); ) cats.tick((now += 40));
      };
      run(() => false, start);
      cats.deliver();
      run(() => cats.cats[0]!.carrying, 60_000);
      expect(cats.cats[0]!.at).toEqual(layout.pickup);
      run(() => cats.sentAt > 0, 60_000);
      expect(cats.cats[0]).toMatchObject({ at: layout.chute, carrying: false });
      // And then it has a life of its own again.
      run(() => cats.cats[0]!.doing === "walk", 600_000);
      expect(cats.cats[0]!.doing).toBe("walk");
    }
});

test("no two cats want the same place, and they stay in the room", () => {
  const layout = arrange(638, 289, 2, false);
  let seed = 1;
  const cats = new Cats(layout, CATS.length, 0, false, () => (seed = (seed * 16807) % 2147483647) / 2147483647);
  for (let now = 0; now < 900_000; now += 40) {
    cats.tick(now);
    expect(new Set(cats.cats.map(({ perch }) => perch.id)).size).toBe(CATS.length);
    for (const { at } of cats.cats) expect(at.x > 0 && at.x < layout.w && at.y > 0 && at.y < layout.h).toBe(true);
  }
});

test("one company that can't take a card doesn't keep it from the others", async () => {
  const got: string[] = [];
  const result = await deliver(["a", "b", "c"], async (id) => {
    if (id === "b") throw new Error("The folder is gone.");
    got.push(id);
  });
  expect(got).toEqual(["a", "c"]);
  expect(result).toEqual({ sent: ["a", "c"], failed: [{ to: "b", why: "The folder is gone." }] });
});
