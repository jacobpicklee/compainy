// Where the tech is and where he goes: to his desk to work, to the racks when he does
// something, to the help desk when he needs you, and to the water cooler now and then.
import type { Tech as TechDoing } from "../../shared/basement.ts";
import type { Pose } from "../office/art/art.ts";
import type { Point } from "../office/layout.ts";
import { Floor } from "../office/path.ts";
import type { BasementLayout, Spot } from "./layout.ts";

const WALK = 58;
const STEP = 6;
/** With nothing to do, he has a coffee of `BREAK` every `ROUND`. */
const ROUND = 80_000, BREAK = 12_000;

/** Where what he's doing is done. */
export function spotFor({ state, doing }: Pick<TechDoing, "state" | "doing">, paused: boolean, now: number): Spot["id"] {
  if (paused) return "seat";
  switch (state) {
    case "waiting": return "counter";
    case "acting": return /program|process|\bapps?\b|\bquit/i.test(doing) ? "switchboard" : "racks";
    case "idle": return now % ROUND > ROUND - BREAK ? "coffee" : "seat";
    case "thinking": return "seat";
  }
}

export class Tech {
  spot: Spot;
  at: Point;
  path: Point[] = [];
  settled = true;
  walked = 0;
  pose: Pose = "seated_back";
  z = 0;
  carrying = false;
  private floor: Floor;
  private last: number;
  private doing: Pick<TechDoing, "state" | "doing"> = { state: "idle", doing: "" };
  private paused = false;

  constructor(private layout: BasementLayout, now: number, private still: boolean) {
    this.floor = new Floor(layout);
    this.spot = layout.spots.seat;
    this.at = { ...this.spot.walk };
    this.last = now;
    this.look();
  }

  setLayout(layout: BasementLayout) {
    this.layout = layout;
    this.floor = new Floor(layout);
    this.spot = layout.spots[this.spot.id];
    Object.assign(this, { at: { ...this.spot.walk }, path: [], settled: true });
  }

  set(doing: Pick<TechDoing, "state" | "doing">, paused: boolean) {
    this.doing = doing;
    this.paused = paused;
  }

  /** What he's doing now decides where he wants to be. */
  private choose(now: number) {
    const wanted = this.layout.spots[spotFor(this.doing, this.paused, this.still ? 0 : now)];
    if (wanted.id === this.spot.id) return;
    this.spot = wanted;
    this.carrying = wanted.id === "counter";
    if (this.still) Object.assign(this, { at: { ...wanted.walk }, path: [], settled: true });
    else Object.assign(this, { settled: false, path: this.floor.path(this.at, wanted.walk) });
  }

  tick(now: number) {
    const seconds = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.choose(now);
    if (!this.settled) {
      let left = WALK * seconds;
      const start = left;
      while (left > 0 && this.path.length) {
        const next = this.path[0]!;
        const [dx, dy] = [next.x - this.at.x, next.y - this.at.y];
        const away = Math.hypot(dx, dy);
        if (away <= left) {
          this.at = { ...next };
          this.path.shift();
          left -= away;
        } else {
          this.at = { x: this.at.x + (dx / away) * left, y: this.at.y + (dy / away) * left };
          left = 0;
        }
      }
      this.walked += start - left;
      if (!this.path.length) this.settled = true;
    }
    this.look();
  }

  private look() {
    if (!this.settled) {
      const next = this.path[0] ?? this.at;
      const north = next.y < this.at.y && Math.abs(next.y - this.at.y) > Math.abs(next.x - this.at.x) * 0.6;
      [this.pose, this.z] = [north ? "walking_back" : "walking", this.at.y];
      return;
    }
    this.z = this.spot.z;
    if (this.spot.id !== "seat") return void (this.pose = this.spot.pose);
    this.pose = !this.paused && (this.doing.state === "thinking" || this.doing.state === "acting") ? "typing_back" : "seated_back";
  }

  where = (): Point => (this.settled ? this.spot.at : this.at);
  frame = (now: number) => (!this.settled ? Math.floor(this.walked / STEP) : this.pose.startsWith("typing") && !this.still ? Math.floor(now / 140) : 0);
}
