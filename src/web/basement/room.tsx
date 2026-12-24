// The basement's room, filling the window. Everything in it that does something is a button laid
// over its drawing, so it also works with a keyboard or a screen reader. Nothing else is
// around it: what needs you is in the room.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { Tech as TechDoing } from "../../shared/basement.ts";
import { pendingOrders, type BasementState } from "../lib/basement.ts";
import { count } from "../lib/text.ts";
import type { Box } from "../office/layout.ts";
import { leastTarget, Notice, type Sign } from "../office/sign.tsx";
import { useFrames, useSize, useStill } from "../office/stage.ts";
import { arrange, scaleFor } from "./layout.ts";
import { BasementPainter, type Pointed } from "./paint.ts";
import { Tech } from "./tech.ts";
import { NAMES, THINGS, type Thing } from "./things.ts";

const sideOf = ({ x, w }: Box, room: number) => (x + w / 2 < room * 0.3 ? "left" : x + w / 2 > room * 0.7 ? "right" : undefined);
export function BasementRoom({ state, tech: doing, christmas, focus, sign, onUse }: {
  state: BasementState;
  /** The tech as the room shows him. See `techOf`. */
  tech: TechDoing;
  christmas: boolean;
  /** What the viewer looks at closely. */
  focus: Thing | null;
  /** Hangs under the dial. */
  sign: Sign | null;
  onUse(thing: Thing): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const still = useStill();
  const [hover, setHover] = useState<Pointed | null>(null);
  const painter = useRef<BasementPainter>(null);
  painter.current ??= new BasementPainter();
  const tech = useRef<Tech>(null);
  const techButton = useRef<HTMLButtonElement>(null);
  const bubble = useRef<HTMLParagraphElement>(null);
  const lift = useRef(0);
  const least = useMemo(leastTarget, []);

  const scale = size ? scaleFor(size.width, size.height, devicePixelRatio) : 1;
  const layout = useMemo(() => (size ? arrange(Math.ceil(size.width / scale), Math.ceil(size.height / scale)) : null), [size, scale]);
  if (layout && !tech.current) tech.current = new Tech(layout, performance.now(), still);
  useEffect(() => void (layout && tech.current?.setLayout(layout)), [layout]);
  useEffect(() => void tech.current?.set({ state: doing.state, doing: doing.doing }, state.paused), [doing.state, doing.doing, state.paused, layout]);
  const waiting = pendingOrders(state).length;
  const names = { ...NAMES, computer: `${doing.name}'s computer` };

  const person = { w: Math.max(least / scale, 26), h: 50 };
  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !layout || !tech.current) return;
    tech.current.tick(now);
    const target = focus === "lift" ? 2 : 0;
    lift.current += Math.sign(target - lift.current) * Math.min(0.2, Math.abs(target - lift.current));
    painter.current!.paint(pen, layout, tech.current, { data: { ...state, tech: doing }, waiting, christmas, hover, lift: lift.current, still }, now);
    const { x, y } = tech.current.where();
    if (techButton.current) techButton.current.style.transform = `translate(${Math.round((x - person.w / 2) * scale)}px, ${Math.round((y - person.h) * scale)}px)`;
    const words = bubble.current;
    if (words && size) {
      const text = doing.state === "waiting" && tech.current.settled && waiting ? `Got a minute? ${count(waiting, "work order needs", "work orders need")} you.` : "";
      if (words.textContent !== text) words.textContent = text;
      words.hidden = !text;
      if (text) {
        const half = words.offsetWidth / 2;
        const middle = Math.min(Math.max(x * scale, half + 8), size.width - half - 8);
        words.style.setProperty("--tail", `${Math.round(x * scale - middle + half)}px`);
        words.style.transform = `translate(${Math.round(middle - half)}px, ${Math.round(Math.max(8, (y - 74) * scale - words.offsetHeight))}px)`;
      }
    }
  });

  const look = (id: Pointed) => ({
    onPointerEnter: () => setHover(id),
    onPointerLeave: () => setHover((now) => (now === id ? null : now)),
    onFocus: (event: React.FocusEvent) => event.target.matches(":focus-visible") && setHover(id),
    onBlur: () => setHover((now) => (now === id ? null : now)),
  });
  const labelOf = (thing: Thing) =>
    thing === "stop" && state.paused ? "The emergency stop: start the tech again"
    : thing === "orders" ? (waiting ? `${count(waiting, "work order")} on the help desk, waiting for you` : "The help desk's tray, empty")
    : THINGS[thing];
  /** Over its drawing, and never too small to hit. */
  const at = ({ x, y, w, h }: Box): CSSProperties => {
    const [width, height] = [Math.max(least, w * scale), Math.max(least, h * scale)];
    return { left: (x + w / 2) * scale - width / 2, top: (y + h / 2) * scale - height / 2, width, height };
  };

  // Step closer to what's being looked at.
  let camera: CSSProperties = {};
  if (focus && layout && tech.current) {
    const place = layout.places.find(([thing]) => thing === focus)?.[1];
    const { x, y } = tech.current.where();
    const point = focus === "tech" ? { x, y: y - 20 } : place ? { x: place.x + place.w / 2, y: place.y + place.h / 2 } : null;
    if (point) camera = { transformOrigin: `${point.x * scale}px ${point.y * scale}px`, transform: `scale(${focus === "lift" ? 2.6 : 1.6})` };
  }

  return (
    <div ref={box} className={focus ? "room near-by basement" : "room basement"}>
      <div className="room-camera" style={camera}>
        {layout && <canvas ref={canvas} width={layout.w} height={layout.h} style={{ width: layout.w * scale, height: layout.h * scale }} aria-hidden="true" />}
        {layout?.places.map(([thing, place]) => (
          <button key={thing} type="button" className="hotspot" data-use={thing} style={at(place)} aria-label={labelOf(thing)} {...look(thing)} onClick={() => onUse(thing)}>
            {hover === thing && names[thing] && <span className="name" data-side={sideOf(place, layout.w)} data-below={place.y < 30 || undefined}>{names[thing]}</span>}
          </button>
        ))}
        {layout && (
          <button type="button" className="hotspot ornament" style={at({ x: layout.cat.x, y: layout.cat.y, w: 24, h: 16 })} aria-label="Byte, the cat, asleep on the warmest rack" {...look("cat")}>
            {hover === "cat" && <span className="name" data-below>Byte, asleep on the warm rack</span>}
          </button>
        )}
        {layout?.vending && (
          <div role="img" className="hotspot ornament" style={at({ x: layout.vending.x, y: layout.vending.y, w: 28, h: 52 })} aria-label="A vending machine, mostly energy drinks" {...look("vending")}>
            {hover === "vending" && <span className="name" data-side="left">Mostly energy drinks</span>}
          </div>
        )}
        {layout?.bench && (
          <div role="img" className="hotspot ornament" style={at({ x: layout.bench.x, y: layout.bench.y, w: 50, h: 34 })} aria-label="A workbench, with a Mac mini opened up" {...look("bench")}>
            {hover === "bench" && <span className="name">A Mac mini, opened up</span>}
          </div>
        )}
        {layout && (
          <button ref={techButton} type="button" className="hotspot person" data-person="tech" style={{ width: person.w * scale, height: person.h * scale }} aria-label={`${doing.name}, the tech: ${doing.doing}`} {...look("tech")} onClick={() => onUse("tech")}>
            {hover === "tech" && <span className="name">{doing.name}</span>}
          </button>
        )}
        {layout && sign && <Notice sign={sign} style={{ left: (layout.dial.x - 8) * scale, top: (layout.dial.y + 34) * scale }} />}
        <p ref={bubble} className="says" aria-hidden="true" hidden />
      </div>
    </div>
  );
}
