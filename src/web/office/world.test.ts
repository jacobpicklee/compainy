import { beforeEach, describe, expect, test } from "bun:test";
import type { Role } from "../../shared/types.ts";
import { arrange } from "./layout.ts";
import { World } from "./world.ts";

const ROLES: Role[] = ["pm", "architect", "senior_dev", "junior_dev", "qa", "reviewer", "infosec", "uiux", "muse", "janitor", "coach"];
const SIZES = { wide: arrange(480, 300), tall: arrange(250, 520) };
let now: number;
let world: World;

/** A repeatable kind of chance. */
const dice = (seed = 7) => () => (seed = (seed * 16807) % 2147483647) / 2147483647;
function open(layout = SIZES.wide, still = false) {
  now = 1000;
  world = new World(layout, now, still, dice());
  for (const role of ROLES) world.add(role, role, "waiting");
}
function pass(seconds: number) {
  for (let i = 0; i < seconds * 20; i++) world.tick((now += 50));
}
const where = (id: string) => world.find(id)!.spot.id;
const isThere = (id: string) => world.find(id)!.settled;
beforeEach(() => open());

describe.each(Object.entries(SIZES))("in the %s office", (_, layout) => {
  beforeEach(() => open(layout));

  test("people with work sit at their own desk, InfoSec stands by the lift, Muse sits on the beanbag, and the Janitor and the Coach stand by their things", () => {
    for (const role of ROLES) world.set(role, "typing");
    pass(1);
    expect(world.people.map(({ spot, pose }) => [spot.id, pose])).toEqual([
      ["pm-seat", "typing"], ["architect-seat", "typing"], ["senior_dev-seat", "typing_back"], ["junior_dev-seat", "typing_back"], ["qa-seat", "typing"],
      ["reviewer-seat", "typing"], ["post", "standing"], ["uiux-seat", "typing"], ["muse-seat", "typing"], ["closet", "standing"], ["flipchart", "standing"],
    ]);
  });

  test("everybody can get to the owner and back", () => {
    for (const role of ROLES) {
      world.set(role, "waiting", true);
      pass(20);
      expect([where(role), isThere(role)]).toEqual(["owner-1", true]);
      world.set(role, "typing", false);
      pass(20);
      expect([where(role), isThere(role)]).toEqual([role === "infosec" ? "post" : role === "janitor" ? "closet" : role === "coach" ? "flipchart" : `${role}-seat`, true]);
    }
  });
});

test("the Architect thinks at the whiteboard", () => {
  world.set("architect", "thinking");
  world.set("pm", "thinking");
  pass(20);
  expect([where("architect"), where("pm")]).toEqual(["whiteboard", "pm-seat"]);
});

test("three can wait at the owner's desk, and the next one moves up", () => {
  for (const role of ["pm", "architect", "senior_dev", "qa"]) world.set(role, "waiting", true);
  pass(20);
  expect(["pm", "architect", "senior_dev"].map(where)).toEqual(["owner-1", "owner-2", "owner-3"]);
  expect(where("qa")).toBe("qa-seat");
  world.set("architect", "reading", false);
  pass(20);
  expect(["pm", "architect", "senior_dev", "qa"].map(where)).toEqual(["owner-1", "architect-seat", "owner-3", "owner-2"]);
  expect(isThere("qa")).toBe(true);
});

describe("an errand", () => {
  test("takes somebody to a colleague, to say something and come back", () => {
    world.send("pm", "qa", "All yours!");
    pass(0.2);
    expect(world.find("pm")).toMatchObject({ carrying: true, settled: false, spot: { id: "qa-visit" } });
    while (!isThere("pm")) pass(0.1);
    pass(0.1);
    expect(world.find("pm")).toMatchObject({ carrying: false, line: { text: "All yours!" } });
    pass(6);
    expect(world.find("pm")!.line).toBeNull();
    pass(20);
    expect([where("pm"), isThere("pm")]).toEqual(["pm-seat", true]);
  });

  test("comes before waiting for the owner, and several are done in turn, without the oldest", () => {
    world.set("pm", "waiting", true);
    for (const text of ["old", "first", "second"]) world.send("pm", "architect", text);
    const heard = new Set<string>();
    for (let i = 0; i < 600; i++) {
      pass(0.1);
      const { line } = world.find("pm")!;
      if (line) heard.add(line.text);
    }
    expect([...heard]).toEqual(["first", "second"]);
    expect(where("pm")).toBe("owner-1");
  });

  test("goes to InfoSec's post, and is forgotten when they leave on the way", () => {
    const team = world.people.map(({ id, role }) => ({ id, role, state: "waiting" as const, asking: false }));
    world.send("pm", "infosec", "For you!");
    pass(20);
    expect([where("pm"), world.find("pm")!.line]).toEqual(["pm-seat", null]);
    world.send("pm", "infosec", "One more!");
    pass(0.2);
    expect(where("pm")).toBe("post-visit");
    world.setTeam(team.filter(({ id }) => id !== "infosec"));
    pass(20);
    expect([where("pm"), world.find("infosec")]).toEqual(["pm-seat", undefined]);
    world.setTeam(team);
    expect(where("infosec")).toBe("post");
  });

  test("to or from somebody who isn't here is nothing", () => {
    world.send("pm", "nobody", "Hello?");
    world.send("nobody", "pm", "Hello?");
    pass(1);
    expect(where("pm")).toBe("pm-seat");
  });
});

describe("with nothing to do", () => {
  test("people take a break, each in a place of their own, and come back for work", () => {
    for (const role of ROLES) world.set(role, "idle");
    const places = new Set<string>();
    for (let i = 0; i < 40; i++) {
      pass(5);
      const taken = world.people.map(({ spot }) => spot.id);
      expect(new Set(taken).size).toBe(taken.length);
      taken.forEach((id) => places.add(id));
    }
    expect(places.size).toBeGreaterThan(6);
    world.set("qa", "running");
    pass(20);
    expect(world.find("qa")).toMatchObject({ settled: true, pose: "typing", spot: { id: "qa-seat" } });
  });

  test("they fall asleep at their desk after a while, and work wakes them up", () => {
    const asleep = () => world.people.filter(({ pose }) => pose === "seated_sleeping").length;
    for (const role of ROLES) world.set(role, "idle");
    pass(60);
    expect(asleep()).toBe(0);
    let seen = 0;
    for (let i = 0; i < 100 && !seen; i++) {
      pass(5);
      seen = asleep();
    }
    expect(seen).toBeGreaterThan(0);
    for (const role of ROLES) world.set(role, "reading");
    pass(0.1);
    expect(asleep()).toBe(0);
  });
});

test("with reduced motion people are where they should be at once, and pets stay put", () => {
  open(SIZES.wide, true);
  world.setPets(["cat"]);
  const { x, y } = world.pets[0]!.at;
  world.set("pm", "waiting", true);
  world.tick((now += 50));
  expect(world.find("pm")).toMatchObject({ settled: true, at: SIZES.wide.owner.visits[0]!.walk });
  pass(30);
  expect(world.pets[0]!.at).toEqual({ x, y });
});

test("a room of another size keeps everybody's place", () => {
  world.set("pm", "waiting", true);
  pass(20);
  world.setLayout(SIZES.tall);
  expect(world.find("pm")).toMatchObject({ settled: true, spot: { id: "owner-1" }, at: SIZES.tall.owner.visits[0]!.walk });
});
