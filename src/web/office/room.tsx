// One company's office, filling the window. Everything in it that does something is
// a button, laid over its drawing, so it also works with a keyboard or a screen reader.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ActivityState, Role } from "../../shared/types.ts";
import type { Look } from "./art/art.ts";
import { dressed } from "./christmas.ts";
import { arrange, scaleFor, type Box, type PlaceId, type Use } from "./layout.ts";
import { petsOf } from "./looks.ts";
import { RoomPainter, type RoomView } from "./paint.ts";
import { leastTarget, Notice, type Sign } from "./sign.tsx";
import { useFrames, useSize, useStill } from "./stage.ts";
import { World } from "./world.ts";

export interface Teammate {
  id: string;
  role: Role;
  /** Their own desk, or the broom closet. */
  place: PlaceId;
  name: string;
  look: Look;
  state: ActivityState;
  /** Waiting for the owner. */
  asking: boolean;
  /** What a screen reader says about them. */
  about: string;
}
/** Somebody goes over to a colleague with something. */
export interface Handoff {
  id: number;
  from: string;
  to: string;
  text: string;
}
export interface Saying {
  id: number;
  who: string;
  text: string;
}

export interface RoomProps extends Pick<RoomView, "lights" | "notes" | "papers" | "paperwork" | "christmas" | "theme" | "hour"> {
  team: Teammate[];
  /** The clock only tells the time. */
  labels: Record<Exclude<Use, "clock">, string>;
  handoff: Handoff | null;
  saying: Saying | null;
  /** What the viewer looks at closely. */
  focus: string | null;
  liftOpen: boolean;
  /** Hangs between the clock and the lift. */
  sign?: Sign | null;
  onUse(what: Use): void;
  onPerson(id: string): void;
}

/** Where a name has room next to the edge of the window. */
const sideOf = ({ x, w }: Box, room: number) => (x + w / 2 < room * 0.3 ? "left" : x + w / 2 > room * 0.7 ? "right" : undefined);

export function Room(props: RoomProps) {
  const { team, labels, focus, christmas, theme } = props;
  const pets = petsOf(theme);
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const still = useStill();
  const [hover, setHover] = useState<string | null>(null);
  const painter = useRef<RoomPainter>(null);
  painter.current ??= new RoomPainter();
  const world = useRef<World>(null);
  const lift = useRef(0);
  const moving = useRef(new Map<string, HTMLElement>());
  const least = useMemo(leastTarget, []);

  const scale = size ? scaleFor(size.width, size.height, devicePixelRatio) : 1;
  const layout = useMemo(() => (size ? arrange(Math.ceil(size.width / scale), Math.ceil(size.height / scale), christmas, theme) : null), [size, scale, christmas, theme]);
  if (layout && !world.current) {
    world.current = new World(layout, performance.now(), still);
    world.current.setTeam(team);
  }

  useEffect(() => void (layout && world.current!.setLayout(layout)), [layout]);
  useEffect(() => void world.current?.setPets(pets.map(({ kind }) => kind)), [pets, layout === null]);
  // Before the next picture, which knows only their looks.
  useLayoutEffect(() => world.current?.setTeam(team), [team]);
  const { handoff, saying } = props;
  useEffect(() => void (handoff && world.current?.send(handoff.from, handoff.to, handoff.text)), [handoff]);
  useEffect(() => void (saying && world.current?.say(saying.who, saying.text)), [saying]);

  const put = (key: string, x: number, y: number) => {
    const element = moving.current.get(key);
    if (element) element.style.transform = `translate(${Math.round(x * scale)}px, ${Math.round(y * scale)}px)`;
  };
  const person = { w: Math.max(least / scale, 26), h: 50 }, pet = { w: Math.max(least / scale, 30), h: Math.max(least / scale, 24) };
  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !layout || !world.current) return;
    world.current.tick(now);
    const target = props.liftOpen ? 2 : 0;
    lift.current += Math.sign(target - lift.current) * Math.min(0.2, Math.abs(target - lift.current));
    const looks = Object.fromEntries(team.map(({ id, role, look }) => [id, christmas ? dressed(look, role) : look]));
    painter.current!.paint(pen, layout, world.current, { ...props, looks, lift: lift.current, hover, still }, now);
    for (const someone of world.current.people) {
      const { x, y } = someone.settled ? someone.spot.at : someone.at;
      put(someone.id, x - person.w / 2, y - person.h);
      const bubble = moving.current.get(`${someone.id} says`);
      if (!bubble) continue;
      const text = someone.line?.text ?? "";
      if (bubble.textContent !== text) bubble.textContent = text;
      bubble.hidden = !text;
      if (!text || !size) continue;
      const half = bubble.offsetWidth / 2;
      const middle = Math.min(Math.max(x * scale, half + 8), size.width - half - 8);
      bubble.style.setProperty("--tail", `${Math.round(x * scale - middle + half)}px`);
      bubble.style.transform = `translate(${Math.round(middle - half)}px, ${Math.round(Math.max(8, (y - 56) * scale - bubble.offsetHeight))}px)`;
    }
    world.current.pets.forEach(({ at }, i) => put(`pet-${i}`, at.x - pet.w / 2, at.y + 2 - pet.h));
  });

  const held = (key: string) => (element: HTMLElement | null) => {
    if (element) moving.current.set(key, element);
    else moving.current.delete(key);
  };
  const look = (id: string) => ({
    onPointerEnter: () => setHover(id),
    onPointerLeave: () => setHover((now) => (now === id ? null : now)),
    onFocus: (event: React.FocusEvent) => event.target.matches(":focus-visible") && setHover(id),
    onBlur: () => setHover((now) => (now === id ? null : now)),
  });

  const places = useMemo((): [Exclude<Use, "clock">, Box][] => {
    if (!layout) return [];
    const { board, lift, lights, owner, things } = layout;
    const pad = (box: Box, by: number): Box => ({ x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 });
    const standing = things.flatMap(({ use, x, y, w, h }) => (use && use !== "clock" ? [[use, { x, y, w, h }] as [typeof use, Box]] : []));
    return [
      ["board", pad(board, 4)], ["lift", lift], ["lights", pad(lights, 3)], ...standing,
      ["papers", pad(owner.tray, 2)], ["computer", { x: owner.x, y: owner.y - 4, w: 56, h: 48 }],
    ];
  }, [layout]);
  /** Over its drawing, and never too small to hit. */
  const at = ({ x, y, w, h }: Box): CSSProperties => {
    const [width, height] = [Math.max(least, w * scale), Math.max(least, h * scale)];
    return { left: (x + w / 2) * scale - width / 2, top: (y + h / 2) * scale - height / 2, width, height };
  };

  // Step closer to what's being looked at.
  let camera: CSSProperties = {};
  if (focus && size && layout) {
    const someone = world.current?.find(focus);
    const place = places.find(([use]) => use === focus)?.[1];
    const point = someone ? { x: someone.at.x, y: someone.at.y - 20 } : place ? { x: place.x + place.w / 2, y: place.y + place.h / 2 } : null;
    if (point) camera = { transformOrigin: `${point.x * scale}px ${point.y * scale}px`, transform: `scale(${focus === "lift" ? 2.6 : 1.6})` };
  }

  return (
    <div ref={box} className={focus ? "room near-by" : "room"}>
      <div className="room-camera" style={camera}>
        {layout && <canvas ref={canvas} width={layout.w} height={layout.h} style={{ width: layout.w * scale, height: layout.h * scale }} aria-hidden="true" />}
        {places.map(([use, place]) => (
          <button key={use} type="button" className="hotspot" data-use={use} style={at(place)} aria-label={labels[use]} {...look(use)} onClick={() => props.onUse(use)} />
        ))}
        {layout && props.sign && <Notice sign={props.sign} style={{ right: 4 * scale, top: (layout.clock.y + layout.clock.h + 1) * scale }} />}
        {layout?.props.map(({ prop, ...place }, i) => (
          <div key={i} role="img" className="hotspot ornament" style={at(place)} aria-label={prop.name} onPointerEnter={() => setHover(`prop-${i}`)} onPointerLeave={() => setHover((now) => (now === `prop-${i}` ? null : now))}>
            {hover === `prop-${i}` && <span className="name" data-side={sideOf(place, layout.w)} data-below={place.y < 14 || undefined}>{prop.name}</span>}
          </div>
        ))}
        {layout && pets.map(({ kind, name }, i) => (
          <button key={i} ref={held(`pet-${i}`)} type="button" className="hotspot" style={{ width: pet.w * scale, height: pet.h * scale }} aria-label={`Pet ${name ?? `the ${kind}`}`} {...look(`pet-${i}`)} onClick={() => world.current?.pet(i)}>
            {name && hover === `pet-${i}` && <span className="name">{name}</span>}
          </button>
        ))}
        {layout && team.map(({ id, name, about }) => (
          <button key={id} ref={held(id)} type="button" className="hotspot person" data-person={id} style={{ width: person.w * scale, height: person.h * scale }} aria-label={about} {...look(id)} onClick={() => props.onPerson(id)}>
            {hover === id && <span className="name">{name}</span>}
          </button>
        ))}
        {layout && team.map(({ id }) => <p key={id} ref={held(`${id} says`)} className="says" aria-hidden="true" hidden />)}
      </div>
    </div>
  );
}
