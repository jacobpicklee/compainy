// Where the cats are and what they are up to. They nap, sit about and change places now and
// then, and the first one carries cards from the desk to the pipe. Knows only time and places.
import type { Point } from "../office/layout.ts";
import { Floor } from "../office/path.ts";
import { walk } from "../office/world.ts";
import type { Perch, SuiteLayout } from "./layout.ts";

const STROLL = 24, ERRAND = 78;
export const HOP_MS = 320;

export interface Cat {
  at: Point;
  path: Point[];
  walked: number;
  west: boolean;
  doing: "walk" | "sit" | "sleep";
  /** Where it is, or is going. */
  perch: Perch;
  /** On its way up or down. */
  hop: { from: Point; to: Point; since: number } | null;
  z: number;
  until: number;
  /** Petted until then. */
  happy: number;
  /** Has a card in its mouth. */
  carrying: boolean;
}

/** Where each one starts, the most important first, for rooms with fewer places. */
const HOMES = ["bowls", "desk", "tree-top", "sofa", "tank", "cushion"];

export class Cats {
  readonly cats: Cat[] = [];
  /** When the last card went down the pipe. */
  sentAt = -Infinity;
  private floor: Floor;
  private last: number;
  private errand: "fetch" | "carry" | null = null;

  constructor(private layout: SuiteLayout, count: number, private now: number, private still = false, private random: () => number = Math.random) {
    this.floor = new Floor(layout);
    this.last = now;
    for (let i = 0; i < count; i++) this.cats.push(this.settled(this.perchCalled(HOMES[i]!)));
  }

  private perchCalled = (id: string) => this.layout.perches.find((perch) => perch.id === id) ?? this.layout.perches[0]!;
  private settled(perch: Perch): Cat {
    return { perch, at: { ...perch.at }, z: perch.z, west: perch.west, doing: perch.does, path: [], walked: 0, hop: null, until: this.now + 12_000 + this.random() * 60_000, happy: 0, carrying: false };
  }

  /** Puts everybody on the same places in a room of another size. A card that was being carried counts as sent. */
  setLayout(layout: SuiteLayout) {
    this.layout = layout;
    this.floor = new Floor(layout);
    this.errand = null;
    this.cats.forEach((cat, i) => {
      const same = layout.perches.find(({ id }) => id === cat.perch.id);
      Object.assign(cat, this.settled(same ?? layout.perches.find((perch) => !this.cats.some((other) => other !== cat && other.perch.id === perch.id)) ?? this.perchCalled(HOMES[i]!)));
    });
  }

  pet(index: number) {
    const cat = this.cats[index]!;
    cat.happy = this.now + 2_500;
    if (cat.path.length || cat.hop) return;
    cat.doing = "sit";
    cat.until = this.now + 6_000;
  }

  /** A card goes down. While one is on its way, the next goes along with it. */
  deliver() {
    if (this.still || this.errand) return;
    this.errand = "fetch";
    this.go(this.cats[0]!, this.layout.pickup);
  }

  /** On the floor, or up somewhere. */
  private isUp = ({ perch, at }: Cat) => at.x === perch.at.x && at.y === perch.at.y && (perch.at.x !== perch.walk.x || perch.at.y !== perch.walk.y);

  private go(cat: Cat, to: Point) {
    let from = cat.hop?.to ?? cat.at;
    // Not all the way up first, if it was just jumping there.
    if (cat.hop ? cat.hop.to.x === cat.perch.at.x && cat.hop.to.y === cat.perch.at.y : this.isUp(cat)) {
      from = cat.perch.walk;
      cat.hop = { from: { ...cat.at }, to: { ...from }, since: this.now };
    }
    cat.path = this.floor.path(from, to);
    cat.doing = "walk";
  }

  tick(now: number) {
    this.now = now;
    // A page that was in the background has no steps to catch up on.
    const seconds = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.cats.forEach((cat, i) => this.move(cat, i, seconds));
  }

  private move(cat: Cat, i: number, seconds: number) {
    const busy = i === 0 && this.errand !== null;
    if (cat.hop) {
      const { from, to, since } = cat.hop;
      const share = Math.min(1, (this.now - since) / HOP_MS);
      cat.at = { x: from.x + (to.x - from.x) * share, y: from.y + (to.y - from.y) * share - Math.sin(share * Math.PI) * 12 };
      cat.z = Math.max(from.y, to.y, cat.perch.z);
      if (Math.abs(to.x - from.x) > 1) cat.west = to.x < from.x;
      if (share < 1) return;
      cat.at = { ...to };
      cat.hop = null;
      if (!cat.path.length) this.settle(cat);
      return;
    }
    if (cat.path.length) {
      const { x } = cat.at;
      cat.walked += walk(cat, (busy ? ERRAND : STROLL) * seconds);
      if (Math.abs(cat.at.x - x) > 0.01) cat.west = cat.at.x < x;
      cat.z = cat.at.y;
      if (cat.path.length) return;
      if (busy) return this.arrived(cat);
      const { walk: foot, at } = cat.perch;
      if (foot.x === at.x && foot.y === at.y) this.settle(cat);
      else cat.hop = { from: { ...cat.at }, to: { ...at }, since: this.now };
      return;
    }
    if (cat.until > this.now || this.still) return;
    // One at a time, or it gets restless in here.
    const free = this.layout.perches.filter(({ id }) => !this.cats.some(({ perch }) => perch.id === id));
    const next = free[Math.floor(this.random() * free.length)];
    if (!next || this.cats.some((other) => other !== cat && other.path.length)) return void (cat.until = this.now + 5_000);
    this.go(cat, next.walk);
    cat.perch = next;
  }

  private settle(cat: Cat) {
    const { at, z, west, does } = cat.perch;
    Object.assign(cat, { at: { ...at }, z, west, doing: does, until: this.now + 25_000 + this.random() * 70_000 });
  }

  /** The mail cat is at the desk, or at the pipe. */
  private arrived(cat: Cat) {
    if (this.errand === "fetch") {
      this.errand = "carry";
      cat.carrying = true;
      return this.go(cat, this.layout.chute);
    }
    this.errand = null;
    this.sentAt = this.now;
    Object.assign(cat, { carrying: false, doing: "sit", west: true, happy: this.now + 2_500, until: this.now + 5_000 });
  }
}
