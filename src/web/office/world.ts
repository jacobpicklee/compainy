// Who is where in the office, and why. It only knows about time and places, so it can
// be tested without a browser. What people do comes from outside, through `set` and `send`.
import type { ActivityState, Role } from "../../shared/types.ts";
import type { Pose } from "./art/art.ts";
import { spotsOf, type Layout, type Point, type Spot, type Workplace } from "./layout.ts";
import { Floor } from "./path.ts";

/** Pixels per second. */
const WALK = 58;
const PET_WALK = 22;
/** How far somebody walks between two drawings of a walk. */
const STEP = 6;
const TALK_MS = 5_000;
const NAP_AFTER_MS = 90_000;

export interface Line {
  text: string;
  until: number;
}

export interface Person {
  id: string;
  role: Role;
  state: ActivityState;
  since: number;
  /** Waiting for the owner, at the owner's desk. */
  asking: boolean;
  at: Point;
  path: Point[];
  walked: number;
  /** Where they are, or are going. */
  spot: Spot;
  /** On their spot, and not on their way to it. */
  settled: boolean;
  pose: Pose;
  z: number;
  carrying: boolean;
  line: Line | null;
  /** When they look for something else to do on their break. */
  restless: number;
  errands: { to: string; text: string; said?: boolean }[];
}

export interface Pet {
  kind: "cat" | "dog";
  at: Point;
  path: Point[];
  walked: number;
  west: boolean;
  doing: "walk" | "sit" | "sleep";
  until: number;
  /** Petted until then. */
  happy: number;
}

const WORKING: ReadonlySet<ActivityState> = new Set(["thinking", "reading", "typing", "running", "talking"]);
export const isWorking = (state: ActivityState) => WORKING.has(state);

export class World {
  readonly people: Person[] = [];
  readonly pets: Pet[] = [];
  private floor: Floor;
  private last: number;

  constructor(private layout: Layout, private now: number, private still = false, private random: () => number = Math.random) {
    this.floor = new Floor(layout);
    this.last = now;
  }

  /** Moves everybody to the same places in a room of another size. */
  setLayout(layout: Layout) {
    this.layout = layout;
    this.floor = new Floor(layout);
    for (const person of this.people) {
      const spot = spotsOf(layout).find(({ id }) => id === person.spot.id) ?? this.workplace(person).seat;
      this.place(person, spot);
    }
    for (const pet of this.pets) Object.assign(pet, { at: this.floor.somewhere(this.random()), path: [] });
  }

  private workplace = ({ role }: Pick<Person, "role">): Workplace => (role === "infosec" ? this.layout.post : role === "muse" ? this.layout.beanbag : role === "janitor" ? this.layout.closet : role === "coach" ? this.layout.flipchart : this.layout.desks[role]);

  /** Who works here now. Whatever was on its way to somebody who left is forgotten. */
  setTeam(team: Pick<Person, "id" | "role" | "state" | "asking">[]) {
    const isHere = (id: string) => team.some((person) => person.id === id);
    this.people.splice(0, Infinity, ...this.people.filter(({ id }) => isHere(id)));
    for (const person of this.people) person.errands = person.errands.filter(({ to }) => isHere(to));
    for (const { id, role, state, asking } of team) this.find(id) ? this.set(id, state, asking) : this.add(id, role, state, asking);
  }

  add(id: string, role: Role, state: ActivityState, asking = false) {
    const person: Person = {
      id, role, state, asking, since: this.now, at: { x: 0, y: 0 }, path: [], walked: 0, spot: this.workplace({ role }).seat, settled: true,
      pose: "standing", z: 0, carrying: false, line: null, restless: this.now + 8_000 + this.random() * 30_000, errands: [],
    };
    this.people.push(person);
    this.place(person, this.wanted(person));
    return person;
  }

  /** Keeps the animals that can stay, when the office gets others. */
  setPets(kinds: Pet["kind"][]) {
    this.pets.length = Math.min(this.pets.length, kinds.length);
    kinds.forEach((kind, i) => (this.pets[i] ? (this.pets[i].kind = kind) : this.addPet(kind)));
  }

  private addPet(kind: Pet["kind"]) {
    this.pets.push({ kind, at: this.floor.somewhere(this.random()), path: [], walked: 0, west: false, doing: "sit", until: this.now + 3_000, happy: 0 });
  }

  find = (id: string) => this.people.find((person) => person.id === id);

  set(id: string, state: ActivityState, asking = false) {
    const person = this.find(id);
    if (!person) return;
    if (person.state !== state) person.since = this.now;
    if (state === "idle" && person.state !== "idle") person.restless = 0;
    Object.assign(person, { state, asking });
  }

  say(id: string, text: string, ms = TALK_MS) {
    const person = this.find(id);
    if (person) person.line = { text, until: this.now + ms };
  }

  /** Walks over to a colleague with some papers and says something. */
  send(from: string, to: string, text: string) {
    const person = this.find(from);
    if (!person || !this.find(to)) return;
    if (person.errands.length > 1) person.errands.shift(); // nobody needs to watch old news
    person.errands.push({ to, text });
  }

  pet(index: number) {
    const pet = this.pets[index]!;
    Object.assign(pet, { path: [], doing: "sit", until: this.now + 4_000, happy: this.now + 2_500 });
  }

  // ---- Where everyone should be

  private taken = (spot: Spot, by: Person) => this.people.some((other) => other !== by && other.spot.id === spot.id);

  private wanted(person: Person): Spot {
    const { owner, whiteboard, breaks } = this.layout;
    const errand = person.errands[0];
    if (errand) return this.workplace(this.find(errand.to)!).visit;
    const { seat } = this.workplace(person);
    if (person.asking) return owner.visits.find((spot) => spot.id === person.spot.id) ?? owner.visits.find((spot) => !this.taken(spot, person)) ?? seat;
    if (person.state === "thinking" && person.role === "architect") return whiteboard;
    if (person.state !== "idle") return seat;
    // Someone is on their way with something for them.
    if (this.people.some((other) => other.errands[0]?.to === person.id)) return seat;
    if (person.restless > this.now && person.spot.id !== seat.id) return person.spot;
    if (person.restless > this.now) return seat;
    person.restless = this.now + 18_000 + this.random() * 40_000;
    // After a long time without work, some go and have a nap at their desk.
    if (this.now - person.since > NAP_AFTER_MS && this.random() < 0.4) return seat;
    const free = breaks.filter((spot) => !this.taken(spot, person) && spot.id !== person.spot.id);
    return free[Math.floor(this.random() * free.length)] ?? seat;
  }

  private place(person: Person, spot: Spot) {
    Object.assign(person, { spot, at: { ...spot.walk }, path: [], settled: true });
    this.draw(person);
  }

  // ---- Time

  tick(now: number) {
    this.now = now;
    // A page that was in the background has no steps to catch up on.
    const seconds = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    for (const person of this.people) this.move(person, seconds);
    for (const pet of this.pets) this.roam(pet, seconds);
  }

  private move(person: Person, seconds: number) {
    if (person.line && person.line.until < this.now) person.line = null;
    const errand = person.errands[0];
    if (errand && person.settled && person.spot === this.workplace(this.find(errand.to)!).visit) {
      if (!errand.said) {
        errand.said = true;
        person.carrying = false;
        person.line = { text: errand.text, until: this.now + TALK_MS };
      } else if (!person.line) person.errands.shift();
    }
    const spot = this.wanted(person);
    if (spot.id !== person.spot.id) {
      person.carrying = person.errands.length > 0;
      if (this.still) this.place(person, spot);
      else Object.assign(person, { spot, settled: false, path: this.floor.path(person.at, spot.walk) });
    }
    if (!person.settled) {
      person.walked += walk(person, WALK * seconds);
      if (person.path.length === 0) person.settled = true;
    }
    this.draw(person);
  }

  /** How somebody looks now. */
  private draw(person: Person) {
    const { spot, state } = person;
    if (!person.settled) {
      const next = person.path[0]!;
      const north = next.y < person.at.y && Math.abs(next.y - person.at.y) > Math.abs(next.x - person.at.x) * 0.6;
      Object.assign(person, { pose: north ? "walking_back" : "walking", z: person.at.y });
      return;
    }
    person.z = spot.z;
    person.pose = spot.pose;
    if (spot.id !== `${person.role}-seat`) return;
    const busy = state === "typing" || state === "running" || state === "talking";
    if (spot.pose === "seated_back") person.pose = busy ? "typing_back" : "seated_back";
    else if (state === "idle" && this.now - person.since > NAP_AFTER_MS) person.pose = "seated_sleeping";
    else person.pose = busy ? "typing" : "seated";
  }

  frameOf = (person: Person) =>
    !person.settled ? Math.floor(person.walked / STEP) : person.pose.startsWith("typing") && !this.still ? Math.floor(this.now / 140 + person.id.length) : 0;

  private roam(pet: Pet, seconds: number) {
    if (pet.path.length) {
      const { x } = pet.at;
      pet.walked += walk(pet, PET_WALK * seconds);
      if (Math.abs(pet.at.x - x) > 0.01) pet.west = pet.at.x < x;
      if (!pet.path.length) Object.assign(pet, { doing: this.random() < 0.5 ? "sleep" : "sit", until: this.now + 8_000 + this.random() * 30_000 });
    } else if (pet.until < this.now && !this.still) {
      pet.path = this.floor.path(pet.at, this.floor.somewhere(this.random()));
      pet.doing = "walk";
    }
  }
}

/** Moves along a path, and returns how far. */
function walk(mover: { at: Point; path: Point[] }, distance: number): number {
  let left = distance;
  while (left > 0 && mover.path.length) {
    const next = mover.path[0]!;
    const [dx, dy] = [next.x - mover.at.x, next.y - mover.at.y];
    const away = Math.hypot(dx, dy);
    if (away <= left) {
      mover.at = { ...next };
      mover.path.shift();
      left -= away;
    } else {
      mover.at = { x: mover.at.x + (dx / away) * left, y: mover.at.y + (dy / away) * left };
      left = 0;
    }
  }
  return distance - left;
}
