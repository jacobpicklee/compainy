// The suite, filling the window. Everything in it that does something is a button laid over
// its drawing, so it also works with a keyboard or a screen reader.
import { useEffect, useMemo, useRef, useState, type CSSProperties, type FocusEvent } from "react";
import type { Look } from "../office/art/art.ts";
import type { Box } from "../office/layout.ts";
import { leastTarget, Notice, type Sign } from "../office/sign.tsx";
import { useFrames, useLetters, useSize, useStill } from "../office/stage.ts";
import type { Slot } from "./art.ts";
import { Cats } from "./cats.ts";
import { arrange, scaleFor, slotAt, type Art } from "./layout.ts";
import { CATS } from "./look.ts";
import { SuitePainter } from "./paint.ts";

export type Use = "send" | "tray" | "mirror" | "lease" | "lift";

/** Cards that were just sent, for the mail cat to carry. */
export interface Sent {
  id: number;
  text: string;
}
const SAYS_MS = 7_000;

/** Which drawing belongs to what, for the light around it. */
const DRAWN: Record<Use, string> = { send: "desk", tray: "tray", mirror: "mirror", lease: "model", lift: "lift" };
const NAMES: Partial<Record<string, string>> = { desk: "Write a card", tray: "Waiting for you", mirror: "The mirror", model: "Rent out a floor", owner: "You", portrait: "The founder" };

export function SuiteRoom({ slots, waiting, look, hour, christmas, focus, sign, sent, onUse, onSlot }: {
  slots: Slot[];
  /** Cards that wait for the owner, everywhere together. */
  waiting: number;
  look: Look;
  hour: number;
  christmas: boolean;
  /** What the viewer looks at closely. */
  focus: Use | null;
  sign: Sign | null;
  sent: Sent | null;
  onUse(what: Use): void;
  onSlot(companyId: string): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const still = useStill();
  const letters = useLetters();
  const [hover, setHover] = useState<string | null>(null);
  const painter = useRef<SuitePainter>(null);
  painter.current ??= new SuitePainter();
  const cats = useRef<Cats>(null);
  const buttons = useRef<(HTMLButtonElement | null)[]>([]);
  const bubble = useRef<HTMLParagraphElement>(null);
  const words = useRef({ text: "", until: 0 });
  const lift = useRef(0);
  const least = useMemo(leastTarget, []);

  const scale = size ? scaleFor(size.width, size.height, devicePixelRatio) : 1;
  const layout = useMemo(() => (size ? arrange(Math.ceil(size.width / scale), Math.ceil(size.height / scale), slots.length, christmas) : null), [size, scale, slots.length, christmas]);
  if (layout && !cats.current) cats.current = new Cats(layout, CATS.length, performance.now(), still);
  useEffect(() => void (layout && cats.current?.setLayout(layout)), [layout]);
  // Whoever comes back to the room isn't told again.
  const last = useRef(sent);
  useEffect(() => {
    if (!sent || sent === last.current) return;
    last.current = sent;
    words.current = { text: sent.text, until: performance.now() + SAYS_MS };
    cats.current?.deliver();
  }, [sent]);

  const pet = { w: Math.max(least / scale, 28), h: Math.max(least / scale, 22) };
  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !layout || !cats.current || !letters || !size) return;
    cats.current.tick(now);
    const target = focus === "lift" ? 2 : 0;
    lift.current += Math.sign(target - lift.current) * Math.min(0.2, Math.abs(target - lift.current));
    painter.current!.paint(pen, layout, cats.current, { look, hour, christmas, slots, waiting, busy: focus === "send", lift: lift.current, hover, still }, now);
    cats.current.cats.forEach(({ at }, i) => {
      const button = buttons.current[i];
      if (button) button.style.transform = `translate(${Math.round((at.x - pet.w / 2) * scale)}px, ${Math.round((at.y + 2 - pet.h) * scale)}px)`;
    });
    const says = bubble.current;
    if (!says) return;
    const text = words.current.until > now ? words.current.text : "";
    if (says.textContent !== text) says.textContent = text;
    says.hidden = !text;
    if (!text) return;
    const { x, y } = layout.owner;
    const half = says.offsetWidth / 2;
    const middle = Math.min(Math.max(x * scale, half + 8), size.width - half - 8);
    says.style.setProperty("--tail", `${Math.round(x * scale - middle + half)}px`);
    says.style.transform = `translate(${Math.round(middle - half)}px, ${Math.round(Math.max(8, (y - 58) * scale - says.offsetHeight))}px)`;
  });

  const point = (id: string) => ({
    onPointerEnter: () => setHover(id),
    onPointerLeave: () => setHover((now) => (now === id ? null : now)),
    onFocus: (event: FocusEvent) => event.target.matches(":focus-visible") && setHover(id),
    onBlur: () => setHover((now) => (now === id ? null : now)),
  });
  /** Over its drawing, and never too small to hit. */
  const at = ({ x, y, w, h }: Box): CSSProperties => {
    const [width, height] = [Math.max(least, w * scale), Math.max(least, h * scale)];
    return { left: (x + w / 2) * scale - width / 2, top: (y + h / 2) * scale - height / 2, width, height };
  };

  const thing = (art: Art): Box | undefined => layout?.things.find((piece) => piece.art === art);
  const places: [Use, Box, string][] = layout
    ? [
        ["lift", layout.lift, "The elevator, to the companies, the street and the basement"],
        ["send", { ...layout.desk, y: layout.desk.y - 40, h: layout.desk.h + 40 }, "Your desk. Write a card and send it down"],
        ["tray", layout.papers, waiting ? "Papers on your desk: what waits for you in every company" : "The tray on your desk, empty"],
        ["mirror", thing("mirror")!, "The mirror. Choose what you look like"],
        ["lease", thing("model")!, "A model of the building, with a floor to rent out to a new company"],
      ]
    : [];
  const portrait = thing("portrait");

  // Step closer to what's being looked at.
  let camera: CSSProperties = {};
  const near = focus && places.find(([use]) => use === focus)?.[1];
  if (near) camera = { transformOrigin: `${(near.x + near.w / 2) * scale}px ${(near.y + near.h / 2) * scale}px`, transform: `scale(${focus === "lift" ? 2.6 : 1.6})` };

  return (
    <div ref={box} className={focus ? "room near-by" : "room"}>
      <div className="room-camera" style={camera}>
        {layout && <canvas ref={canvas} width={layout.w} height={layout.h} style={{ width: layout.w * scale, height: layout.h * scale }} aria-hidden="true" />}
        {layout && slots.map(({ id, name, waiting, paused }, i) => {
          // All that have no row of their own share the last one, which leaves the choice to the owner.
          if (i > layout.shown) return null;
          const rest = i === layout.shown;
          const about = [rest ? "Send a card down to another company" : `Send a card down to ${name}`, !rest && waiting > 0 && "Somebody there waits for you", !rest && paused && "It's paused"].filter(Boolean).join(". ");
          return <button key={id} type="button" className="hotspot" data-use={`slot-${id}`} style={at(slotAt(layout, i))} aria-label={about} {...point(`slot-${i}`)} onClick={() => (rest ? onUse("send") : onSlot(id))} />;
        })}
        {places.map(([use, place, label]) => (
          <button key={use} type="button" className="hotspot" data-use={use} style={at(place)} aria-label={label} {...point(DRAWN[use])} onClick={() => onUse(use)}>
            {hover === DRAWN[use] && NAMES[DRAWN[use]] && <span className="name" data-side={place.x < 60 ? "left" : place.x + place.w > layout!.w - 60 ? "right" : undefined}>{NAMES[DRAWN[use]]}</span>}
          </button>
        ))}
        {portrait && (
          <div role="img" className="hotspot ornament" style={at(portrait)} aria-label="A portrait of a very important cat" {...point("portrait")}>
            {hover === "portrait" && <span className="name" data-below>{NAMES.portrait}</span>}
          </div>
        )}
        {layout && CATS.map(({ name, about }, i) => (
          <button
            key={name} ref={(element) => void (buttons.current[i] = element)} type="button" className="hotspot" style={{ width: pet.w * scale, height: pet.h * scale }}
            aria-label={`Pet ${name}, ${about}`} {...point(`cat-${i}`)} onClick={() => cats.current?.pet(i)}
          >
            {hover === `cat-${i}` && <span className="name">{name}</span>}
          </button>
        ))}
        {layout && sign && <Notice sign={sign} style={{ right: 4 * scale, top: 4 * scale }} />}
        <p ref={bubble} className="says" aria-hidden="true" hidden />
      </div>
    </div>
  );
}
