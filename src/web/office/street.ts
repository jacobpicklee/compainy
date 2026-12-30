// The front of the building, seen from across the street. Every company has a floor,
// and you can see through the windows who's in and what they are up to.
import type { OfficeTheme } from "../../shared/theme.ts";
import type { ActivityState, Role } from "../../shared/types.ts";
import { blank, drawn, person as figureOf, picture, type Look, type Picture } from "./art/art.ts";
import { bows, bulb, bulbsFor, decoration, dressed, fir, petHat, snowOn, TWINKLE_MS, TWINKLES } from "./christmas.ts";
import { mix, shade } from "./colour.ts";
import type { Box } from "./layout.ts";
import { styleOf } from "./looks.ts";
import { broom, SCREEN, question } from "./paint.ts";
import { cut, propsOf } from "./props.ts";
import { chance, drawClouds, drawSnow, nightAt, outside, type Outside } from "./sky.ts";
import { drawFloor, drawWall } from "./surfaces.ts";
import { isWorking } from "./world.ts";

type Pen = CanvasRenderingContext2D;

export interface Storey {
  id: string;
  name: string;
  lights: boolean;
  theme: OfficeTheme | null;
  people: { role: Role; look: Look; state: ActivityState; asking: boolean }[];
  /** Draws who's behind the windows, when they aren't a team. */
  inside?(pen: Pen, room: Box, now: number, christmas: boolean): void;
}

const STOREY = 74;
const LOBBY = 64;
const ROOF = 46;
const STREET = 30;
export const streetHeight = (storeys: number) => storeys * STOREY + LOBBY + ROOF + STREET;

export interface Street {
  w: number;
  h: number;
  building: Box;
  /** From the top. */
  floors: { id: string; box: Box }[];
  entrance: Box;
}

/** `ids` go up from the lowest floor. */
export function planStreet(w: number, h: number, ids: string[]): Street {
  const width = Math.min(w - 12, 330);
  const x = Math.round((w - width) / 2);
  const all = [...ids].reverse();
  const height = all.length * STOREY + LOBBY;
  const y = h - STREET - height;
  return {
    w, h,
    building: { x, y, w: width, h: height },
    floors: all.map((id, i) => ({ id, box: { x, y: y + i * STOREY, w: width, h: STOREY } })),
    entrance: { x: Math.round(x + width / 2) - 34, y: h - STREET - 54, w: 68, h: 54 },
  };
}

const BRICK = "#8c4a3c";
const TRIM = "#d8c3a0";

export class StreetPainter {
  private view: Outside | null = null;
  private front: Picture | null = null;
  /** The walls behind the windows of each floor. */
  private walls = new Map<string, Picture>();
  private lights: Picture[] = [];
  private key = "";

  paint(pen: Pen, street: Street, storeys: Storey[], options: { hour: number; christmas: boolean; hover: string | null; still: boolean }, now: number) {
    const { w, h, building } = street;
    const hour = Math.round(options.hour * 6) / 6;
    const night = nightAt(hour);
    const { christmas } = options;
    const key = `${w} ${h} ${hour} ${christmas} ${storeys.map(({ id, name, lights, theme, people }) => `${id} ${name} ${lights} ${people.length} ${theme ? idOf(theme) : ""}`).join()}`;
    if (key !== this.key) {
      this.view = outside(w, h - STREET + 8, hour, "city", christmas);
      this.front = this.drawFront(street, storeys, night, christmas);
      this.walls = new Map(storeys.map((storey) => [storey.id, drawBehind(building.w, storey, night)]));
      this.lights = christmas ? this.hangLights(street, storeys) : [];
      this.key = key;
    }
    const time = options.still ? 0 : now;
    pen.drawImage(this.view!.sky, 0, 0);
    drawClouds(pen, w, this.view!.cloud, time, h * 0.7);
    pen.drawImage(this.view!.city, 0, 0);

    for (const { id, box } of street.floors) this.drawInside(pen, box, storeys.find((storey) => storey.id === id), time, christmas);
    pen.drawImage(this.front!, 0, 0);
    for (const { id, box } of street.floors) {
      const storey = storeys.find((storey) => storey.id === id);
      if (storey?.theme) drawFronts(pen, box, storey, christmas, time);
    }
    if (christmas) {
      pen.drawImage(this.lights[options.still ? 1 : Math.floor(time / TWINKLE_MS) % TWINKLES]!, 0, 0);
      this.pavement(pen, street, time);
    }
    for (const { id, box } of street.floors) {
      if (options.hover === id) {
        pen.fillStyle = "#ffe7a026";
        pen.fillRect(box.x, box.y, box.w, box.h);
        pen.strokeStyle = "#fff6c9";
        pen.strokeRect(box.x + 0.5, box.y + 0.5, box.w - 1, box.h - 1);
      }
      const storey = storeys.find((storey) => storey.id === id);
      storey?.people.forEach((person, i) => {
        if (person.asking) question(pen, middleOf(box, i, storey), box.y + 18 + Math.round(Math.sin(time / 350) * 2));
      });
    }
    // Light from the street lamps and the entrance.
    if (night > 0.3) {
      const pool = (x: number, y: number, r: number, colour: string) => {
        const light = pen.createRadialGradient(x, y, 1, x, y, r);
        light.addColorStop(0, colour);
        light.addColorStop(1, `${colour.slice(0, 7)}00`);
        pen.globalCompositeOperation = "screen";
        pen.fillStyle = light;
        pen.fillRect(x - r, y - r, r * 2, r * 2);
        pen.globalCompositeOperation = "source-over";
      };
      pool(building.x + building.w / 2, h - STREET - 18, 60, "#ffcf8058");
      for (const x of lampsOf(street)) pool(x, h - STREET - 44, 42, "#ffd98a66");
    }
    const cat = picture("cat_walk", Math.floor(time / 130) % 8);
    const x = Math.round((((time / 1000) * 14) % (w + 80)) - 40);
    pen.drawImage(cat, x, h - 30);
    if (!christmas) return;
    const { hat, x: dx, y: dy } = petHat("cat_walk", cat, 1);
    pen.drawImage(hat, x + dx, h - 30 + dy);
    drawSnow(pen, w, h, time);
  }

  /** What stands in the snow. */
  private pavement(pen: Pen, { w, h, building, entrance }: Street, now: number) {
    const ground = h - STREET + 10;
    const beat = Math.floor(now / TWINKLE_MS);
    const set = (name: "snowman" | "tree" | "presents" | "cane", middle: number, base: number) => {
      const drawing = decoration(name);
      const x = Math.round(middle - drawing.w / 2);
      if (x < 0 || x + drawing.w > w) return;
      pen.drawImage(drawn(drawing, name === "snowman" ? (beat % 5 === 4 ? 1 : 0) : beat), x, base - drawing.h);
    };
    // Next to the building if there's room, or in front of it.
    const beside = building.x > 60;
    set("tree", beside ? building.x - 44 : building.x + 24, ground);
    set("presents", beside ? building.x - 70 : building.x + 48, ground + 3);
    set("snowman", beside ? building.x + building.w + 44 : building.x + building.w - 24, ground + 1);
    set("cane", entrance.x - 8, ground - 4);
    set("cane", entrance.x + entrance.w + 8, ground - 4);
  }

  /** Lights along every floor and around the roof, at each moment. */
  private hangLights({ w, h, building, floors }: Street, storeys: Storey[]): Picture[] {
    const pictures = Array.from({ length: TWINKLES }, () => blank(w, h));
    const [branches, pen] = blank(w, h);
    const bulbs: [x: number, y: number, colour: string][] = [];
    const along = (y: number, accent: string, below?: Storey) => {
      const colours = bulbsFor(accent);
      // Names stay readable.
      const name = below ? signWidth(below.name) / 2 + Math.max(0, ...propsOf(below.theme, true).map((prop) => (prop.place === "front" ? cut(prop).w + 6 : 0))) : 0;
      for (const at of bows(building.x + 1, building.x + building.w - 2, building.w / 5, y, 4)) {
        fir(pen, at.x, at.y);
        if (at.along % 8 === 4 && Math.abs(at.x - building.x - building.w / 2) > name + 2) bulbs.push([at.x, at.y + 4, colours[bulbs.length % colours.length]!]);
      }
    };
    const companies = floors.map(({ id }) => storeys.find((storey) => storey.id === id));
    along(building.y - 6, "#ff9ad0", companies[0]);
    floors.forEach(({ box }, i) => along(box.y + 68, styleOf(companies[i]?.theme ?? null).accent, companies[i + 1]));
    pictures.forEach(([, light], phase) => {
      light.drawImage(branches, 0, 0);
      bulbs.forEach(([x, y, colour], i) => bulb(light, x, y, colour, (i * 2 + phase) % TWINKLES !== 0));
    });
    return pictures.map(([picture]) => picture);
  }

  /** What you see through one floor's windows. */
  private drawInside(pen: Pen, box: Box, storey: Storey | undefined, now: number, christmas: boolean) {
    const top = box.y + 18, height = 46;
    const lit = storey?.lights ?? false;
    if (!storey || isEmpty(storey)) {
      pen.fillStyle = "#3a3d4a";
      pen.fillRect(box.x, top, box.w, height);
      pen.fillStyle = shade("#3a3d4a", -2);
      pen.fillRect(box.x, top + 30, box.w, height - 30);
      return;
    }
    pen.drawImage(this.walls.get(storey.id)!, box.x, top);
    storey.inside?.(pen, { x: box.x, y: top, w: box.w, h: height }, now, christmas);
    const { woodPaint } = styleOf(storey.theme);
    const own = box.w / windowsOf(storey);
    storey.people.forEach((person, i) => {
      const x = middleOf(box, i, storey);
      const works = isWorking(person.state);
      const glow = works ? SCREEN[person.state] : undefined;
      pen.save();
      pen.beginPath();
      // Nobody's desk reaches into the next window.
      pen.rect(x - own / 2, top, own, height);
      pen.clip();
      const standing = person.asking || person.role === "janitor";
      const atDesk = works || person.state === "waiting";
      const pose = standing ? "standing" : works ? "typing" : atDesk ? "seated" : "holding_coffee";
      const figure = figureOf(christmas ? dressed(person.look, person.role) : person.look, pose, works ? Math.floor(now / 140 + i) : 0);
      pen.drawImage(figure.picture, Math.round(x - figure.x), Math.round(top + (standing ? 64 : atDesk ? 48 : 58) - figure.y));
      if (!standing && atDesk) {
        pen.drawImage(picture("desk", 0, woodPaint), x - 28, top + 33);
        pen.drawImage(picture("desk_front"), x - 28, top + 33);
      }
      if (person.role === "janitor") broom(pen, x + 9, top + 60, works ? Math.floor(now / 220) : 0);
      if (glow) {
        const light = pen.createRadialGradient(x, top + 26, 1, x, top + 26, 26);
        light.addColorStop(0, `${glow}70`);
        light.addColorStop(1, `${glow}00`);
        pen.globalCompositeOperation = "screen";
        pen.fillStyle = light;
        pen.fillRect(x - 26, top, 52, height);
      }
      pen.restore();
    });
    if (!lit) {
      pen.fillStyle = "#15173066";
      pen.fillRect(box.x, top, box.w, height);
    }
  }

  /** The wall with holes for the windows, the roof, and the street. */
  private drawFront({ w, h, building, floors, entrance }: Street, storeys: Storey[], night: number, christmas: boolean): Picture {
    const [canvas, pen] = blank(w, h);
    const tone = (colour: string) => mix(colour, "#232650", night * 0.55);
    const brick = tone(BRICK), trim = tone(TRIM), line = "#16121a";
    const { x, y, w: width, h: height } = building;

    // Roof: ears, because the cats on the top floor asked for them, a water tank, a parapet and the name of the building.
    for (const left of [x + 8, x + width - 42])
      for (let i = 0; i < 24; i++) {
        const half = Math.round(i * 0.7);
        pen.fillStyle = line;
        pen.fillRect(left + 16 - half, y - 31 + i, half * 2 + 2, 1);
        if (i < 2) continue;
        pen.fillStyle = brick;
        pen.fillRect(left + 17 - half, y - 31 + i, half * 2, 1);
        if (i < 9) continue;
        pen.fillStyle = tone("#e8a0b4");
        pen.fillRect(left + 22 - half, y - 31 + i, half * 2 - 10, 1);
      }
    const roomy = width > 300;
    const tank = x + width - 88;
    const planks = tone("#7d5a46");
    for (const [dx, dy, w, h, colour] of [
      [2, -18, 3, 12, line], [25, -18, 3, 12, line], [13, -18, 3, 12, line], [-1, -39, 32, 22, line], [4, -44, 22, 6, line], [10, -47, 10, 4, line],
      [0, -38, 30, 20, planks], [5, -43, 20, 5, shade(planks, -2)], [11, -46, 8, 3, shade(planks, -2)], [0, -32, 30, 1, shade(planks, -3)], [0, -24, 30, 1, shade(planks, -3)],
    ] as const) {
      if (!roomy) break;
      pen.fillStyle = colour;
      pen.fillRect(tank + dx, y + dy, w, h);
    }
    pen.fillStyle = shade(planks, -1);
    if (roomy) for (let i = 4; i < 30; i += 5) pen.fillRect(tank + i, y - 38, 1, 20);
    pen.fillStyle = line;
    pen.fillRect(x - 5, y - 8, width + 10, 9);
    pen.fillStyle = trim;
    pen.fillRect(x - 4, y - 7, width + 8, 7);
    pen.fillStyle = shade(trim, -2);
    for (let i = x; i < x + width; i += 6) pen.fillRect(i, y - 2, 3, 2);
    neon(pen, "compAIny", x + width / 2, y - 22, 20, "#ff7ac4", "#12131e");
    pen.fillStyle = line;
    pen.fillRect(x + width / 2 - 30, y - 12, 2, 5);
    pen.fillRect(x + width / 2 + 28, y - 12, 2, 5);

    // Bricks.
    pen.fillStyle = line;
    pen.fillRect(x - 1, y, width + 2, height);
    pen.fillStyle = brick;
    pen.fillRect(x, y, width, height);
    const random = chance(9);
    for (let row = 0; row * 4 < height; row++)
      for (let i = row % 2 ? -4 : 0; i < width; i += 8) {
        pen.fillStyle = shade(brick, random() < 0.2 ? 0.8 : random() < 0.2 ? -0.8 : 0);
        const left = Math.max(0, i);
        pen.fillRect(x + left, y + row * 4, Math.min(7, width - left), 3);
      }
    pen.fillStyle = shade(brick, -1.5);
    pen.fillRect(x + width - 6, y, 6, height);

    for (const { id, box } of floors) {
      const storey = storeys.find((storey) => storey.id === id);
      // The same building, with a little of what's inside.
      const style = styleOf(storey?.theme ?? null);
      if (storey?.theme) {
        const paint = mix(tone(style.wallColour), brick, 0.45);
        const [strip, ink] = blank(width, 66);
        drawWall(ink, { x: 0, y: 0, w: width, h: 66 }, style.wall, paint, mix(tone(style.wood), brick, 0.4), 34);
        ink.fillStyle = "#1a142420";
        ink.fillRect(width - 6, 0, 6, 66);
        pen.drawImage(strip, x, box.y);
      }
      pen.fillStyle = trim;
      pen.fillRect(x, box.y + 66, width, 4);
      pen.fillStyle = shade(trim, -3);
      pen.fillRect(x, box.y + 70, width, 1);
      const windows = windowsOf(storey);
      for (let i = 0; i < windows; i++) {
        const half = Math.min(27, Math.floor(width / windows / 2) - 3);
        const left = middleOf(box, i, storey) - half;
        pen.fillStyle = line;
        pen.fillRect(left - 3, box.y + 15, half * 2 + 6, 52);
        pen.fillStyle = trim;
        pen.fillRect(left - 2, box.y + 16, half * 2 + 4, 50);
        pen.fillStyle = line;
        pen.fillRect(left - 1, box.y + 17, half * 2 + 2, 48);
        pen.clearRect(left, box.y + 18, half * 2, 46);
        if (christmas) snowOn(pen, left - 3, box.y + 67, half * 2 + 6, 4);
        // Glass.
        pen.fillStyle = "#cfe4ff14";
        pen.fillRect(left, box.y + 18, half * 2, christmas ? 43 : 46);
        pen.fillStyle = "#e6f1ff30";
        for (let j = 0; j < 14; j++) pen.fillRect(left + 4 + j, box.y + 18 + 14 - j, 3, 1);
        if (storey && isEmpty(storey) && i === 2) {
          pen.fillStyle = line;
          pen.fillRect(left + 5, box.y + 28, half * 2 - 10, 26);
          pen.fillStyle = "#f5f1e2";
          pen.fillRect(left + 6, box.y + 29, half * 2 - 12, 24);
          write(pen, "For", left + half, box.y + 36, 10, "#a12c12");
          write(pen, "rent", left + half, box.y + 46, 10, "#a12c12");
        }
      }
      if (storey && !isEmpty(storey)) neon(pen, storey.name, x + width / 2, box.y + 8, 10, style.sign, "#1a1620");
    }

    // The ground floor.
    const ground = h - STREET;
    pen.fillStyle = tone("#5b5566");
    pen.fillRect(x, ground - LOBBY + 4, width, LOBBY - 4);
    pen.fillStyle = tone("#746d82");
    for (let i = 0; i < width; i += 24) pen.fillRect(x + i + 1, ground - LOBBY + 5, Math.min(22, width - i - 2), LOBBY - 6);
    const shop = (left: number, span: number) => {
      pen.fillStyle = line;
      pen.fillRect(left, ground - 46, span, 38);
      pen.fillStyle = mix("#7f9bb0", "#ffcf85", 0.2 + night * 0.65);
      pen.fillRect(left + 2, ground - 44, span - 4, 34);
      pen.drawImage(picture("plant_tall"), left + 6, ground - 50);
      pen.drawImage(picture("plant"), left + span - 30, ground - 38);
      pen.fillStyle = tone("#5b5566");
      pen.fillRect(left, ground - 8, span, 8);
    };
    const side = Math.round(entrance.x - x - 16);
    if (side > 50) {
      shop(x + 10, side - 4);
      shop(entrance.x + entrance.w + 10, side - 4);
    }
    const { x: ex, y: ey, w: ew, h: eh } = entrance;
    const white = tone("#eef3fc");
    pen.fillStyle = line;
    pen.fillRect(ex + 4, ey + 10, ew - 8, eh - 10);
    pen.fillStyle = mix("#93a9b8", "#ffd58f", 0.25 + night * 0.6);
    pen.fillRect(ex + 6, ey + 12, ew / 2 - 7, eh - 12);
    pen.fillRect(ex + ew / 2 + 1, ey + 12, ew / 2 - 7, eh - 12);
    pen.fillStyle = "#c8a04c";
    pen.fillRect(ex + ew / 2 - 4, ey + 32, 2, 8);
    pen.fillRect(ex + ew / 2 + 2, ey + 32, 2, 8);
    for (let i = 0; i < ew + 8; i++) {
      pen.fillStyle = Math.floor(i / 6) % 2 ? tone("#f0e6d0") : tone("#b03a3a");
      pen.fillRect(ex - 4 + i, ey + 2, 1, 10);
    }
    pen.fillStyle = line;
    pen.fillRect(ex - 5, ey + 1, ew + 10, 1);
    pen.fillRect(ex - 5, ey + 12, ew + 10, 1);

    // Pavement and road.
    pen.fillStyle = christmas ? white : tone("#9a97a0");
    pen.fillRect(0, ground, w, 16);
    if (christmas) {
      // Trodden down on the way to the door.
      const random = chance(17);
      for (let i = 0; i < w / 3; i++) {
        pen.fillStyle = random() < 0.5 ? tone("#d3deef") : tone("#ffffff");
        pen.fillRect(Math.floor(random() * w), ground + 2 + Math.floor(random() * 12), 2 + Math.floor(random() * 5), 1);
      }
      pen.fillStyle = tone("#bccae2");
      for (let i = 0; i < 9; i++) pen.fillRect(Math.round(ex + ew / 2 - 20 + i * 5), ground + 3 + (i % 2) * 3 + (i % 3), 3, 1);
    }
    pen.fillStyle = tone("#85828c");
    if (!christmas) for (let i = 0; i < w; i += 20) pen.fillRect(i, ground, 1, 16);
    pen.fillStyle = tone("#6d6a75");
    pen.fillRect(0, ground + 15, w, 2);
    pen.fillStyle = tone("#3c3d48");
    pen.fillRect(0, ground + 17, w, STREET - 17);
    pen.fillStyle = tone("#d9c777");
    for (let i = 6; i < w; i += 36) pen.fillRect(i, ground + 24, 16, 1);
    for (const left of lampsOf({ w, building })) {
      pen.fillStyle = line;
      pen.fillRect(left - 1, ground - 46, 3, 50);
      pen.fillRect(left - 5, ground - 52, 11, 8);
      pen.fillStyle = night > 0.3 ? "#ffe9a8" : "#cfd4d8";
      pen.fillRect(left - 4, ground - 51, 9, 6);
      if (christmas) snowOn(pen, left - 5, ground - 52, 11, 3);
    }
    if (christmas) {
      snowOn(pen, x - 5, y - 8, width + 10, 6);
      if (roomy) snowOn(pen, tank + 4, y - 44, 22, 4);
      snowOn(pen, ex - 5, ey + 1, ew + 10, 5);
      const wreath = drawn(decoration("wreath"));
      pen.drawImage(wreath, Math.round(ex + ew / 2 - wreath.width / 2), ey + 14);
      snowOn(pen, 0, ground + 1, w, 2);
      // Swept off the road.
      pen.fillStyle = tone("#dde6f4");
      for (let i = 0; i < w; i++) pen.fillRect(i, ground + 15, 1, 2 + Math.round(Math.sin(i * 0.2) + Math.sin(i * 0.47)));
    }
    pen.drawImage(picture("plant_flower"), ex - 34, ground - 20);
    pen.drawImage(picture("plant_flower"), ex + ew + 10, ground - 20);
    return canvas;
  }
}

const ids = new WeakMap<OfficeTheme, number>();
let count = 0;
/** Tells two versions of a theme apart. */
function idOf(theme: OfficeTheme): number {
  if (!ids.has(theme)) ids.set(theme, ++count);
  return ids.get(theme)!;
}

/** The wall, floor and lamps of one company, as far as the windows show them. */
function drawBehind(w: number, storey: Storey, night: number): Picture {
  const { lights, theme } = storey;
  const [canvas, pen] = blank(w, 46);
  const style = styleOf(theme);
  // Seen through glass, and in the light of the lamps.
  const seen = (colour: string) => (lights ? mix(mix(colour, "#b59a86", 0.3), "#d9a86c", night * 0.4) : mix(colour, "#1f2238", 0.82));
  if (theme) {
    drawWall(pen, { x: 0, y: 0, w, h: 34 }, style.wall, seen(style.wallColour), seen(style.wood), 22);
    drawFloor(pen, { x: 0, y: 34, w, h: 12 }, style.floor, seen(shade(style.floorColour, -1)));
  } else {
    const wall = lights ? mix("#8a7a78", "#d9a86c", 0.25 + night * 0.5) : "#23253a";
    pen.fillStyle = wall;
    pen.fillRect(0, 0, w, 46);
    pen.fillStyle = shade(wall, -2);
    pen.fillRect(0, 30, w, 16);
  }
  pen.fillStyle = lights ? "#fff0c0" : "#34374e";
  for (let i = 0; i < windowsOf(storey); i++) pen.fillRect(middleOf({ x: 0, y: 0, w, h: 0 }, i, storey) - 8, 1, 16, 2);
  return canvas;
}

/** What hangs next to a company's name: one thing on both sides, or two different ones. */
function drawFronts(pen: Pen, box: Box, { name, theme }: Storey, christmas: boolean, now: number) {
  const props = propsOf(theme, christmas).filter(({ place }) => place === "front").map(cut).filter(({ w }) => w);
  const [first, second = first] = props;
  if (!first) return;
  const half = signWidth(name) / 2 + 4;
  [first, second!].forEach((drawing, side) => {
    const x = Math.round(box.x + box.w / 2 + (side ? half : -half - drawing.w));
    if (x < box.x + 2 || x + drawing.w > box.x + box.w - 2) return;
    pen.drawImage(drawn(drawing, Math.floor(now / 620)), x, box.y + 16 - drawing.h);
  });
}

/** Nobody has moved in yet. */
const isEmpty = ({ id }: Storey) => id === "new";
/** How many windows a floor has: one for everybody. */
const windowsOf = (storey: Storey | undefined) => Math.max(5, storey?.people.length ?? 0);
/** The middle of one of a floor's windows. */
const middleOf = (box: Box, i: number, storey: Storey | undefined) => Math.round(box.x + (box.w / windowsOf(storey)) * (i + 0.5));
const lampsOf = ({ w, building }: Pick<Street, "w" | "building">) =>
  building.x > 30 ? [building.x - 18, building.x + building.w + 18].concat(w > 560 ? [building.x - 110, building.x + building.w + 110] : []) : [];

/** Text in the site's pixel letters, without soft edges. Their own size is a multiple of 10. */
export function write(pen: Pen, text: string, middle: number, y: number, size: number, colour: string): number {
  const [canvas, ink] = blank(Math.max(1, text.length * size), size * 2);
  ink.font = `${size}px Nook`;
  ink.textBaseline = "middle";
  ink.fillStyle = colour;
  ink.fillText(text, 0, size);
  const width = Math.ceil(ink.measureText(text).width);
  const image = ink.getImageData(0, 0, canvas.width, canvas.height);
  for (let i = 3; i < image.data.length; i += 4) image.data[i] = image.data[i]! > 110 ? 255 : 0;
  ink.putImageData(image, 0, 0);
  pen.drawImage(canvas, Math.round(middle - width / 2), Math.round(y - size));
  return width;
}

/** As much of a name as fits, and how wide that is. */
export function fitted(text: string, size: number, most = 200): [string, number] {
  const ruler = (letters ??= blank(1, 1)[1]);
  ruler.font = `${size}px Nook`;
  let shown = text;
  while (ruler.measureText(shown).width > most && shown.length > 4) shown = `${shown.slice(0, -2).trimEnd()}…`;
  return [shown, Math.ceil(ruler.measureText(shown).width)];
}
let letters: Pen | null = null;
const signWidth = (name: string) => fitted(name, 10)[1] + 12;

/** Letters that light up, on a dark plate. */
function neon(pen: Pen, text: string, middle: number, y: number, size: number, colour: string, plate: string) {
  const [shown, width] = fitted(text, size);
  pen.fillStyle = plate;
  pen.fillRect(Math.round(middle - width / 2) - 6, Math.round(y - size * 0.6) - 1, width + 12, Math.round(size * 1.2) + 2);
  pen.shadowColor = colour;
  pen.shadowBlur = size / 4;
  write(pen, shown, middle, y, size, colour);
  pen.shadowBlur = 0;
  write(pen, shown, middle, y, size, mix(colour, "#ffffff", 0.5));
}
