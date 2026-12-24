// The street, as it is now, with the building's new basement cut open under the pavement:
// you see the server room glow, and its light says how the Mac is doing.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { blank, person as figureOf, picture, type Picture } from "../../office/art/art.ts";
import { dressed } from "../../office/christmas.ts";
import { shade } from "../../office/colour.ts";
import { crisp } from "../../office/layout.ts";
import { lookOf } from "../../office/looks.ts";
import { Notice } from "../../office/sign.tsx";
import { useFrames, useLetters, useSize, useStill } from "../../office/stage.ts";
import { planStreet, streetHeight, StreetPainter, type Storey } from "../../office/street.ts";
import { greenhouse, guild, market } from "../themes.ts";
import type { Role } from "../../../shared/types.ts";
import { LED, LINE, TECH_LOOK } from "./art.ts";
import { useChristmas } from "./room.tsx";
import { useBasement, type Basement } from "./sample.ts";

const NARROWEST = 226;
/** How deep the basement is, under the pavement. */
const BASEMENT = 70;

const people = (seed: number, roles: Role[], busy: number): Storey["people"] =>
  roles.map((role, i) => ({ role, look: lookOf({ role, spriteSeed: seed + i * 3 }), state: i < busy ? "typing" : "idle", asking: false }));

const STOREYS: Storey[] = [
  { id: "kitty", name: "Kitty", lights: true, theme: guild, people: people(3, ["pm", "senior_dev", "uiux", "qa", "reviewer"], 3) },
  { id: "fernwood", name: "Fernwood", lights: true, theme: greenhouse, people: people(11, ["pm", "senior_dev", "qa", "reviewer"], 1) },
  { id: "night-market", name: "Night Market", lights: false, theme: market, people: people(7, ["pm", "senior_dev", "qa"], 0) },
];

export function BasementStreet({ onBasement }: { onBasement(): void }) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const still = useStill();
  const loaded = useLetters();
  // Headless browsers can take long over the font; the name on the roof can wait, the street can't.
  const [late, setLate] = useState(false);
  useEffect(() => void setTimeout(() => setLate(true), 900), []);
  const letters = loaded || late;
  const christmas = useChristmas();
  const data = useBasement();
  const [hover, setHover] = useState<string | null>(null);
  const [told, setTold] = useState(false);
  const painter = useRef<StreetPainter>(null);
  painter.current ??= new StreetPainter();
  const cellar = useRef<Picture | null>(null);

  const ids = STOREYS.map(({ id }) => id);
  const least = streetHeight(STOREYS.length + 1) + BASEMENT;
  const across = size ? size.width / NARROWEST : 1;
  const scale = size ? crisp(Math.min(across, Math.max((size.height / least) * 1.05, 1.5)), devicePixelRatio) : 1;
  const plan = useMemo(() => {
    if (!size) return null;
    const w = Math.ceil(size.width / scale), h = Math.max(least, Math.ceil(size.height / scale));
    const street = planStreet(w, h - BASEMENT, ids);
    const { building } = street;
    const room = { x: building.x + 8, y: h - BASEMENT + 10, w: building.w - 16, h: BASEMENT - 18 };
    return { street, w, h, room };
  }, [size, scale, least]);
  useLayoutEffect(() => void box.current?.scrollTo(0, box.current.scrollHeight), [plan]);

  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !plan || !letters) return;
    const hour = new Date().getHours() + new Date().getMinutes() / 60;
    painter.current!.paint(pen, plan.street, STOREYS, { hour, christmas, hover, still }, now);
    cellar.current = drawCellar(cellar.current, plan, data, christmas, still ? 0 : now);
    pen.drawImage(cellar.current, 0, plan.h - BASEMENT);
    if (hover === "basement") {
      const { x, y, w, h } = plan.room;
      pen.fillStyle = "#ffe7a026";
      pen.fillRect(x, y, w, h);
      pen.strokeStyle = "#fff6c9";
      pen.strokeRect(x + 0.5, y + 0.5, w - 1, h - 1);
    }
  });

  const at = ({ x, y, w, h }: { x: number; y: number; w: number; h: number }): CSSProperties => ({ left: x * scale, top: y * scale, width: w * scale, height: h * scale });
  const only = { text: "Only the basement opens here", label: "This mockup is about the basement. The offices stay as they are.", onClick: () => setTold(false) };
  return (
    <div ref={box} className="street">
      <h1 className="sr-only">The street</h1>
      {plan && (
        <div className="street-camera" style={{ width: size!.width, height: plan.h * scale }}>
          <canvas ref={canvas} width={plan.w} height={plan.h} style={{ width: plan.w * scale, height: plan.h * scale }} aria-hidden="true" />
          {plan.street.floors.map(({ id, box: floor }) => (
            <button
              key={id} type="button" className="hotspot" style={at(floor)} aria-label={STOREYS.find((storey) => storey.id === id)?.name ?? "An empty floor"}
              onPointerEnter={() => setHover(id)} onPointerLeave={() => setHover(null)} onClick={() => setTold(true)}
            />
          ))}
          <button
            type="button" className="hotspot" style={at(plan.room)} aria-label={`The basement: tech support for this Mac. ${data.headline}`}
            onPointerEnter={() => setHover("basement")} onPointerLeave={() => setHover(null)} onClick={onBasement}
          >
            {hover === "basement" && <span className="sign" style={{ top: -36 }}>Tech support</span>}
          </button>
          {told && <Notice sign={only} style={{ left: (plan.street.building.x + plan.street.building.w / 2) * scale, top: (plan.street.building.y + 20) * scale, translate: "-50% 0" }} />}
        </div>
      )}
    </div>
  );
}

/** Earth under the pavement, and the server room cut open in it. */
function drawCellar(old: Picture | null, plan: { w: number; h: number; room: { x: number; y: number; w: number; h: number }; street: ReturnType<typeof planStreet> }, data: Basement, christmas: boolean, now: number): Picture {
  const { w } = plan;
  const top = plan.h - BASEMENT;
  const [canvas, pen] = old && old.width === w && old.height === BASEMENT ? [old, old.getContext("2d")!] : blank(w, BASEMENT);
  pen.clearRect(0, 0, w, BASEMENT);
  // Layers of earth, with stones and a pipe.
  const layers = [["#5a4232", 0], ["#4a3628", 16], ["#3d2c22", 38], ["#33251d", 56]] as const;
  for (const [colour, y] of layers) {
    pen.fillStyle = colour;
    pen.fillRect(0, y, w, BASEMENT - y);
  }
  for (let i = 0; i < w / 7; i++) {
    const x = (i * 53) % w, y = 4 + ((i * 29) % (BASEMENT - 8));
    pen.fillStyle = shade("#5a4232", (i % 3) - 1);
    pen.fillRect(x, y, 3, 2);
  }
  pen.fillStyle = LINE;
  pen.fillRect(0, 0, w, 2);
  pen.fillStyle = "#6f7480";
  pen.fillRect(0, 26, w, 4);
  pen.fillStyle = "#8f95a2";
  pen.fillRect(0, 26, w, 1);

  // The room, cut open.
  const room = { ...plan.room, y: plan.room.y - top };
  pen.fillStyle = LINE;
  pen.fillRect(room.x - 3, room.y - 3, room.w + 6, room.h + 6);
  pen.fillStyle = "#7d7f86";
  pen.fillRect(room.x - 2, room.y - 2, room.w + 4, room.h + 4);
  pen.fillStyle = "#3b4152";
  pen.fillRect(room.x, room.y, room.w, room.h);
  pen.fillStyle = "#9ea5ae";
  pen.fillRect(room.x, room.y + room.h - 10, room.w, 10);
  pen.fillStyle = "#00000040";
  pen.fillRect(room.x, room.y + room.h - 10, room.w, 2);
  // Bricks, and the tiled floor.
  const floorY = room.y + room.h - 10;
  pen.fillStyle = shade("#3b4152", -1);
  for (let y = room.y + 6; y < floorY; y += 5) {
    pen.fillRect(room.x, y, room.w, 1);
    for (let x = room.x + ((y / 5) % 2 ? 0 : 5); x < room.x + room.w; x += 10) pen.fillRect(x, y - 4, 1, 4);
  }
  for (let x = room.x; x < room.x + room.w; x += 8) {
    pen.fillStyle = (x / 8) % 2 ? "#9ea5ae" : "#949ba5";
    pen.fillRect(x, floorY, Math.min(8, room.x + room.w - x), 10);
  }
  pen.fillStyle = "#00000040";
  pen.fillRect(room.x, floorY, room.w, 2);
  // The tube under the ceiling, with what comes in and goes out sliding along it.
  pen.fillStyle = LINE;
  pen.fillRect(room.x, room.y + 1, room.w, 5);
  pen.fillStyle = "#56627a";
  pen.fillRect(room.x, room.y + 2, room.w, 3);
  pen.fillStyle = "#7d8aa6";
  pen.fillRect(room.x, room.y + 2, room.w, 1);
  for (let i = 0; i < 6; i++) {
    const out = i % 3 === 2;
    const span = room.w + 8;
    const travel = ((now / 40 + i * (span / 6)) % span);
    const x = out ? room.x + room.w - travel : room.x - 4 + travel;
    if (x < room.x || x > room.x + room.w - 4) continue;
    pen.fillStyle = out ? "#ff9a4a" : LED.green;
    pen.fillRect(Math.round(x), room.y + 3, 4, 2);
  }
  // Racks, as many as fit in half the room, never more than four, blinking faster when busier.
  const racks = Math.max(2, Math.min(4, Math.floor((room.w / 2 - 6) / 13)));
  const rackTop = room.y + 10;
  for (let i = 0; i < racks; i++) {
    const x = room.x + 5 + i * 13;
    pen.fillStyle = LINE;
    pen.fillRect(x, rackTop, 12, floorY - rackTop + 2);
    pen.fillStyle = "#2f333e";
    pen.fillRect(x + 1, rackTop + 1, 10, floorY - rackTop);
    pen.fillStyle = "#454b59";
    pen.fillRect(x + 1, rackTop + 1, 10, 1);
    for (let j = 0; j < 6; j++) {
      const y = rackTop + 4 + j * 5;
      pen.fillStyle = "#1f2229";
      pen.fillRect(x + 2, y, 8, 3);
      const on = (now / (900 - data.metrics.cpu * 700) + i * 0.37 + j * 0.21) % 1 < 0.5;
      pen.fillStyle = on ? (christmas && (i + j) % 2 ? LED.red : LED.green) : LED.off;
      pen.fillRect(x + 8, y + 1, 1, 1);
    }
  }
  // The water tank: how full it is, is how much memory is used.
  const tank = { x: room.x + 9 + racks * 13, y: floorY - 22, w: 14, h: 20 };
  pen.fillStyle = LINE;
  pen.fillRect(tank.x - 1, tank.y - 1, tank.w + 2, tank.h + 3);
  pen.fillStyle = "#c9d4e2";
  pen.fillRect(tank.x, tank.y, tank.w, tank.h);
  const used = data.metrics.memory.used / data.metrics.memory.total;
  const water = Math.round((tank.h - 2) * used);
  const pressure = data.metrics.memory.pressure;
  pen.fillStyle = pressure === "critical" ? "#e05a4a" : pressure === "warn" ? "#e8a83a" : "#4a90d8";
  pen.fillRect(tank.x + 1, tank.y + tank.h - 1 - water, tank.w - 2, water);
  pen.fillStyle = "#ffffff55";
  pen.fillRect(tank.x + 2, tank.y + tank.h - 1 - water, tank.w - 4, 1);
  pen.fillStyle = "#8f9aac";
  pen.fillRect(tank.x - 1, tank.y + tank.h + 2, 2, 2);
  pen.fillRect(tank.x + tank.w - 1, tank.y + tank.h + 2, 2, 2);
  // The tech at his desk, typing while he works, with his screen lighting him.
  const desk = { x: Math.max(tank.x + tank.w + 30, room.x + room.w - 46), y: floorY - 21 };
  const look = christmas ? dressed(TECH_LOOK, "pm") : TECH_LOOK;
  const works = data.tech.state === "acting" || data.tech.state === "thinking";
  const figure = figureOf(look, works ? "typing" : "seated", works ? Math.floor(now / 140) : 0);
  pen.save();
  pen.beginPath();
  pen.rect(room.x, room.y, room.w, room.h);
  pen.clip();
  pen.drawImage(figure.picture, Math.round(desk.x - figure.x), Math.round(floorY + 7 - figure.y));
  pen.drawImage(picture("desk"), desk.x - 28, desk.y);
  pen.drawImage(picture("desk_front"), desk.x - 28, desk.y);
  pen.restore();
  const glow = pen.createRadialGradient(desk.x, desk.y - 6, 1, desk.x, desk.y - 6, 24);
  glow.addColorStop(0, works ? "#62f28f55" : "#62f28f2a");
  glow.addColorStop(1, "#62f28f00");
  pen.globalCompositeOperation = "screen";
  pen.fillStyle = glow;
  pen.fillRect(desk.x - 24, room.y, 48, room.h);
  pen.globalCompositeOperation = "source-over";
  // The light by the door: its colour is how the Mac is doing.
  const colour = data.paused ? LED.red : { good: LED.green, warn: LED.amber, bad: LED.red }[data.health];
  const bx = room.x + room.w - 9, by = room.y + 10;
  pen.fillStyle = LINE;
  pen.fillRect(bx - 1, by - 1, 6, 6);
  pen.fillStyle = colour;
  pen.fillRect(bx, by, 4, 4);
  pen.fillStyle = "#ffffff99";
  pen.fillRect(bx, by, 1, 1);
  const light = pen.createRadialGradient(bx + 2, by + 2, 1, bx + 2, by + 2, 30);
  light.addColorStop(0, `${colour}66`);
  light.addColorStop(1, `${colour}00`);
  pen.globalCompositeOperation = "screen";
  pen.fillStyle = light;
  pen.fillRect(room.x, room.y, room.w, room.h);
  pen.globalCompositeOperation = "source-over";
  // A grate in the pavement over it, glowing too.
  const grate = { x: plan.street.building.x + plan.street.building.w - 40, w: 26 };
  pen.fillStyle = LINE;
  pen.fillRect(grate.x - 1, 0, grate.w + 2, 4);
  for (let i = 0; i < grate.w; i += 3) {
    pen.fillStyle = `${colour}`;
    pen.fillRect(grate.x + i, 1, 2, 2);
  }
  return canvas;
}
