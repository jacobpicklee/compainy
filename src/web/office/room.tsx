// One company's office, filling the window. Everything in it that does something is
// a button, laid over its drawing, so it also works with a keyboard or a screen reader.
import { useEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import type { ActivityState, Role } from "../../shared/types.ts";
import type { Look } from "./art/art.ts";
import { arrange, scaleFor, type Box, type Use } from "./layout.ts";
import { RoomPainter, type RoomView } from "./paint.ts";
import { useFrames, useSize, useStill } from "./stage.ts";
import { World } from "./world.ts";

export interface Teammate {
  id: string;
  role: Role;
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
  labels: Record<Use, string>;
  handoff: Handoff | null;
  saying: Saying | null;
  /** What the viewer looks at closely. */
  focus: string | null;
  liftOpen: boolean;
  onUse(what: Use): void;
  onPerson(id: string): void;
}

const PETS = ["cat", "dog"] as const;

export function Room(props: RoomProps) {
  const { team, labels, focus, christmas } = props;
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

  const scale = size ? scaleFor(size.width, size.height, devicePixelRatio) : 1;
  const layout = useMemo(() => (size ? arrange(Math.ceil(size.width / scale), Math.ceil(size.height / scale), christmas) : null), [size, scale, christmas]);
  if (layout && !world.current) {
    world.current = new World(layout, performance.now(), still);
    for (const { id, role, state, asking } of team) world.current.add(id, role, state, asking);
    for (const kind of PETS) world.current.addPet(kind);
  }

  useEffect(() => void (layout && world.current!.setLayout(layout)), [layout]);
  useEffect(() => {
    for (const { id, state, asking } of team) world.current?.set(id, state, asking);
  }, [team]);
  const { handoff, saying } = props;
  useEffect(() => void (handoff && world.current?.send(handoff.from, handoff.to, handoff.text)), [handoff]);
  useEffect(() => void (saying && world.current?.say(saying.who, saying.text)), [saying]);

  const put = (key: string, x: number, y: number) => {
    const element = moving.current.get(key);
    if (element) element.style.transform = `translate(${Math.round(x * scale)}px, ${Math.round(y * scale)}px)`;
  };
  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !layout || !world.current) return;
    world.current.tick(now);
    const target = props.liftOpen ? 2 : 0;
    lift.current += Math.sign(target - lift.current) * Math.min(0.2, Math.abs(target - lift.current));
    const looks = Object.fromEntries(team.map(({ id, look }) => [id, look]));
    painter.current!.paint(pen, layout, world.current, { ...props, looks, lift: lift.current, hover, still }, now);
    for (const person of world.current.people) {
      const { x, y } = person.settled ? person.spot.at : person.at;
      put(person.id, x - 13, y - 50);
      const bubble = moving.current.get(`${person.id} says`);
      if (!bubble) continue;
      const text = person.line?.text ?? "";
      if (bubble.textContent !== text) bubble.textContent = text;
      bubble.hidden = !text;
      if (!text || !size) continue;
      const half = bubble.offsetWidth / 2;
      const middle = Math.min(Math.max(x * scale, half + 8), size.width - half - 8);
      bubble.style.setProperty("--tail", `${Math.round(x * scale - middle + half)}px`);
      bubble.style.transform = `translate(${Math.round(middle - half)}px, ${Math.round(Math.max(8, (y - 56) * scale - bubble.offsetHeight))}px)`;
    }
    world.current.pets.forEach((pet, i) => put(`pet-${i}`, pet.at.x - 15, pet.at.y - 22));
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

  const places = useMemo((): [Use, Box][] => {
    if (!layout) return [];
    const { board, lift, lights, clock, owner, things } = layout;
    const pad = (box: Box, by: number): Box => ({ x: box.x - by, y: box.y - by, w: box.w + by * 2, h: box.h + by * 2 });
    const standing = things.flatMap(({ use, x, y, w, h }) => (use ? [[use, { x, y, w, h }] as [Use, Box]] : []));
    return [
      ["board", pad(board, 4)], ["clock", clock], ["lift", lift], ["lights", pad(lights, 3)], ...standing,
      ["papers", pad(owner.tray, 2)], ["computer", { x: owner.x, y: owner.y - 4, w: 56, h: 48 }],
    ];
  }, [layout]);
  const at = ({ x, y, w, h }: Box): CSSProperties => ({ left: x * scale, top: y * scale, width: w * scale, height: h * scale });

  // Step closer to what's being looked at.
  let camera: CSSProperties = {};
  if (focus && size && layout) {
    const person = world.current?.find(focus);
    const place = places.find(([use]) => use === focus)?.[1];
    const point = person ? { x: person.at.x, y: person.at.y - 20 } : place ? { x: place.x + place.w / 2, y: place.y + place.h / 2 } : null;
    if (point) camera = { transformOrigin: `${point.x * scale}px ${point.y * scale}px`, transform: `scale(${focus === "lift" ? 2.6 : 1.6})` };
  }

  return (
    <div ref={box} className={focus ? "room near-by" : "room"}>
      <div className="room-camera" style={camera}>
        {layout && <canvas ref={canvas} width={layout.w} height={layout.h} style={{ width: layout.w * scale, height: layout.h * scale }} aria-hidden="true" />}
        {places.map(([use, place]) => (
          <button key={use} type="button" className="hotspot" data-use={use} style={at(place)} aria-label={labels[use]} {...look(use)} onClick={() => props.onUse(use)} />
        ))}
        {layout && PETS.map((kind, i) => (
          <button key={kind} ref={held(`pet-${i}`)} type="button" className="hotspot" style={{ width: 30 * scale, height: 24 * scale }} aria-label={`Pet the ${kind}`} {...look(`pet-${i}`)} onClick={() => world.current?.pet(i)} />
        ))}
        {layout && team.map(({ id, name, about }) => (
          <button key={id} ref={held(id)} type="button" className="hotspot person" data-person={id} style={{ width: 26 * scale, height: 50 * scale }} aria-label={about} {...look(id)} onClick={() => props.onPerson(id)}>
            {hover === id && <span className="name">{name}</span>}
          </button>
        ))}
        {layout && team.map(({ id }) => <p key={id} ref={held(`${id} says`)} className="says" aria-hidden="true" hidden />)}
      </div>
    </div>
  );
}
