import { expect, test } from "bun:test";
import { Floor } from "../office/path.ts";
import { arrange } from "./layout.ts";
import { spotFor } from "./tech.ts";
import { THINGS, type Thing } from "./things.ts";

/** The room at its smallest, on laptops, big screens and phones. */
const SIZES: [number, number][] = [[100, 100], [470, 270], [560, 315], [600, 290], [637, 289], [640, 308], [640, 360], [853, 386], [1100, 300], [250, 470], [260, 563], [293, 633], [320, 700], [374, 560]];
const rooms = SIZES.map(([w, h]) => ({ name: `${w}x${h}`, room: arrange(w, h) }));

test("everything that can be pressed is in the room, once and in sight", () => {
  // He walks, so his place isn't in the layout.
  const all = (Object.keys(THINGS) as Thing[]).filter((thing) => thing !== "tech").sort();
  for (const { name, room } of rooms) {
    expect(room.places.map(([thing]) => thing).sort(), name).toEqual(all);
    for (const [thing, { x, y, w, h }] of room.places) {
      const seen = Math.max(0, Math.min(x + w, room.w) - Math.max(x, 0)) * Math.max(0, Math.min(y + h, room.h) - Math.max(y, 0));
      expect(seen / (w * h), `${thing} in ${name}`).toBeGreaterThan(0.9);
    }
  }
});

test("the tech can walk to every place he works at", () => {
  for (const { name, room } of rooms) {
    const floor = new Floor(room);
    for (const spot of Object.values(room.spots)) {
      expect(spot.walk.x > 0 && spot.walk.x < room.w && spot.walk.y > room.floor && spot.walk.y < room.h, `${spot.id} in ${name}`).toBe(true);
      const near = floor.nearest(spot.walk);
      expect(Math.hypot(near.x - spot.walk.x, near.y - spot.walk.y), `${spot.id} in ${name}`).toBeLessThan(40);
    }
  }
});

test("where he is says what he's doing", () => {
  const at = (state: "idle" | "thinking" | "acting" | "waiting", doing = "", paused = false, now = 0) => spotFor({ state, doing }, paused, now);
  expect([at("idle"), at("thinking"), at("waiting"), at("acting", "Checking the racks"), at("acting", "Quitting Steam")]).toEqual(["seat", "seat", "counter", "racks", "switchboard"]);
  // Now and then he has a coffee, but only with nothing to do.
  expect([at("idle", "", false, 79_000), at("thinking", "", false, 79_000), at("waiting", "", true)]).toEqual(["coffee", "seat", "seat"]);
});
