// Finds a way over the floor around the furniture.
import type { Box, Layout, Point } from "./layout.ts";

const CELL = 4;
/** People are this much wider than the point they stand on. */
const ROOM = { x: 8, y: 2 };

export class Floor {
  readonly columns: number;
  readonly rows: number;
  private free: Uint8Array;

  constructor(private layout: Pick<Layout, "w" | "h" | "floor" | "blocked">) {
    this.columns = Math.ceil(layout.w / CELL);
    this.rows = Math.ceil(layout.h / CELL);
    this.free = new Uint8Array(this.columns * this.rows);
    const inside = (p: Point, box: Box) =>
      p.x > box.x - ROOM.x && p.x < box.x + box.w + ROOM.x && p.y > box.y - ROOM.y && p.y < box.y + box.h + ROOM.y;
    for (let i = 0; i < this.free.length; i++) {
      const p = this.middle(i);
      const onFloor = p.x > ROOM.x && p.x < layout.w - ROOM.x && p.y > layout.floor + 4 && p.y < layout.h - 2;
      if (onFloor && !layout.blocked.some((box) => inside(p, box))) this.free[i] = 1;
    }
  }

  private middle = (cell: number): Point => ({ x: (cell % this.columns) * CELL + CELL / 2, y: Math.floor(cell / this.columns) * CELL + CELL / 2 });
  private cellAt = ({ x, y }: Point) =>
    Math.min(this.rows - 1, Math.max(0, Math.floor(y / CELL))) * this.columns + Math.min(this.columns - 1, Math.max(0, Math.floor(x / CELL)));

  isFree = (p: Point) => this.free[this.cellAt(p)] === 1;

  /** The free place closest to a point. */
  nearest(p: Point): Point {
    if (this.isFree(p)) return p;
    let best = p, distance = Infinity;
    for (let i = 0; i < this.free.length; i++) {
      if (!this.free[i]) continue;
      const q = this.middle(i);
      const d = Math.hypot(p.x - q.x, p.y - q.y);
      if (d < distance) [best, distance] = [q, d];
    }
    return best;
  }

  /** A free place picked by a number from 0 to 1. */
  somewhere(share: number): Point {
    const cells = [...this.free.keys()].filter((i) => this.free[i]);
    return this.middle(cells[Math.min(cells.length - 1, Math.floor(share * cells.length))]!);
  }

  /** Whether somebody can walk between all these places. */
  joins(points: Point[]): boolean {
    const goals = new Set(points.map((p) => this.cellAt(this.nearest(p))));
    const [start] = goals;
    if (start === undefined) return true;
    const seen = new Uint8Array(this.free.length);
    seen[start] = 1;
    for (const open = [start]; open.length && goals.size; ) {
      const at = open.pop()!;
      goals.delete(at);
      for (const next of [at % this.columns ? at - 1 : at, (at + 1) % this.columns ? at + 1 : at, at - this.columns, at + this.columns]) {
        if (!this.free[next] || seen[next]) continue;
        seen[next] = 1;
        open.push(next);
      }
    }
    return goals.size === 0;
  }

  /** Corners to walk through, ending at `to`. Straight there when there's no way around. */
  path(from: Point, to: Point): Point[] {
    const start = this.cellAt(this.nearest(from)), goal = this.cellAt(this.nearest(to));
    const came = new Int32Array(this.free.length).fill(-1);
    const cost = new Float64Array(this.free.length).fill(Infinity);
    const end = this.middle(goal);
    const guess = (i: number) => {
      const p = this.middle(i);
      const dx = Math.abs(p.x - end.x) / CELL, dy = Math.abs(p.y - end.y) / CELL;
      return Math.max(dx, dy) + 0.414 * Math.min(dx, dy);
    };
    // Sorted by how long the whole way would be at least. Small enough not to need a heap.
    const open = new Map<number, number>([[start, guess(start)]]);
    cost[start] = 0;
    while (open.size) {
      let at = -1, least = Infinity;
      for (const [i, total] of open) if (total < least) [at, least] = [i, total];
      if (at === goal) break;
      open.delete(at);
      const column = at % this.columns;
      for (const [dx, dy] of STEPS) {
        const x = column + dx, next = at + dx + dy * this.columns;
        if (x < 0 || x >= this.columns || !this.free[next]) continue;
        // Not diagonally past a corner.
        if (dx && dy && !(this.free[at + dx] && this.free[at + dy * this.columns])) continue;
        const total = cost[at]! + (dx && dy ? 1.414 : 1);
        if (total >= cost[next]!) continue;
        cost[next] = total;
        came[next] = at;
        open.set(next, total + guess(next));
      }
    }
    if (start !== goal && came[goal] === -1) return [to];
    const cells: Point[] = [];
    for (let i = goal; i !== start && i !== -1; i = came[i]!) cells.unshift(this.middle(i));
    return this.straighten(from, [...cells.slice(0, -1), to]);
  }

  /** Leaves out every corner that a straight line can skip. */
  private straighten(from: Point, points: Point[]): Point[] {
    const way: Point[] = [];
    let at = from;
    for (let i = 0; i < points.length; ) {
      let j = points.length - 1;
      while (j > i && !this.clear(at, points[j]!)) j--;
      way.push((at = points[j]!));
      i = j + 1;
    }
    return way;
  }

  private clear(a: Point, b: Point): boolean {
    const steps = Math.ceil(Math.hypot(b.x - a.x, b.y - a.y) / 2);
    for (let i = 1; i < steps; i++) if (!this.isFree({ x: a.x + ((b.x - a.x) * i) / steps, y: a.y + ((b.y - a.y) * i) / steps })) return false;
    return true;
  }
}

const STEPS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [1, -1], [-1, 1], [-1, -1]] as const;
