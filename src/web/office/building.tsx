// The front of the building. Every floor is a company, or the suite on top, and a button to go there.
// So is the basement, which you see cut open under the pavement.
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { CellarPainter, cellarRoom, DEPTH } from "../basement/cellar.ts";
import type { BasementState } from "../lib/basement.ts";
import { crisp } from "./layout.ts";
import { Notice, type Sign } from "./sign.tsx";
import { useFrames, useLetters, useSize, useStill } from "./stage.ts";
import { planStreet, streetHeight, StreetPainter, type Storey } from "./street.ts";

const NARROWEST = 226;

export function Building({ storeys, hour, christmas, entering, labelOf, onFloor, entrance, sign, floorSigns = {}, basement }: {
  storeys: Storey[]; hour: number; christmas: boolean;
  /** The floor that's being entered, or "basement". */
  entering: string | null;
  labelOf(id: string): string;
  onFloor(id: string): void;
  entrance?: { label: string; onClick(): void };
  /** Hangs over the entrance. */
  sign?: Sign | null;
  /** A few words under the name of a company, by its id. Its label has to say them too. */
  floorSigns?: Record<string, string>;
  /** `state` is null until something is heard from it. */
  basement: { state: BasementState | null; label: string; onClick(): void };
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const still = useStill();
  const letters = useLetters();
  const [hover, setHover] = useState<string | null>(null);
  const painter = useRef<StreetPainter>(null);
  painter.current ??= new StreetPainter();
  const cellar = useRef<CellarPainter>(null);
  cellar.current ??= new CellarPainter();

  const ids = storeys.map(({ id }) => id).join(" ");
  const least = streetHeight(storeys.length) + DEPTH;
  const density = devicePixelRatio;
  // As large as fits, but never so small that you can't see who's in. Then it scrolls.
  const across = size ? size.width / NARROWEST : 1;
  const scale = size ? crisp(Math.min(across, Math.max((size.height / least) * 1.05, 1.5)), density) : 1;
  const street = useMemo(
    () => (size ? planStreet(Math.ceil(size.width / scale), Math.max(least, Math.ceil(size.height / scale)) - DEPTH, ids ? ids.split(" ") : []) : null),
    [size, scale, least, ids],
  );
  const below = street && cellarRoom(street.building, street.h);
  useLayoutEffect(() => void box.current?.scrollTo(0, box.current.scrollHeight), [street]);

  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (!pen || !street || !letters) return;
    painter.current!.paint(pen, street, storeys, { hour, christmas, hover, still }, now);
    cellar.current!.paint(pen, street.w, street.h, street.building, { state: basement.state, christmas, hover: hover === "basement" }, still ? 0 : now);
  });

  let camera: CSSProperties = {};
  const target = entering === "basement" ? below : street?.floors.find(({ id }) => id === entering)?.box;
  if (target) camera = { transformOrigin: `${(target.x + target.w / 2) * scale}px ${(target.y + target.h / 2) * scale}px`, transform: "scale(3.2)" };
  return (
    <div ref={box} className={entering ? "street entering" : "street"}>
      {street && (
        <div className="street-camera" style={{ width: size!.width, height: (street.h + DEPTH) * scale, ...camera }}>
          <canvas ref={canvas} width={street.w} height={street.h + DEPTH} style={{ width: street.w * scale, height: (street.h + DEPTH) * scale }} aria-hidden="true" />
          {street.floors.map(({ id, box: { x, y, w, h } }) => (
            <button
              key={id} type="button" className="hotspot" data-floor={id} aria-label={labelOf(id)} onClick={() => onFloor(id)}
              style={{ left: x * scale, top: y * scale, width: w * scale, height: h * scale }}
              onPointerEnter={() => setHover(id)} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
              onFocus={(event) => event.target.matches(":focus-visible") && setHover(id)}
            >
              {floorSigns[id] && <span className="sign" style={{ top: 14 * scale }}>{floorSigns[id]}</span>}
            </button>
          ))}
          {below && (
            <button
              type="button" className="hotspot" data-floor="basement" aria-label={basement.label} onClick={basement.onClick}
              style={{ left: below.x * scale, top: below.y * scale, width: below.w * scale, height: below.h * scale }}
              onPointerEnter={() => setHover("basement")} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
              onFocus={(event) => event.target.matches(":focus-visible") && setHover("basement")}
            >
              {hover === "basement" && <span className="sign" style={{ top: -36 }}>Tech support</span>}
            </button>
          )}
          {entrance && (
            <button
              type="button" className="hotspot entrance" aria-label={entrance.label} onClick={entrance.onClick}
              style={{ left: street.entrance.x * scale, top: street.entrance.y * scale, width: street.entrance.w * scale, height: street.entrance.h * scale, "--line": `${scale}px` } as CSSProperties}
            />
          )}
          {sign && <Notice sign={sign} className="over-door" style={{ left: (street.entrance.x + street.entrance.w / 2) * scale, top: (street.entrance.y + 16) * scale }} />}
        </div>
      )}
    </div>
  );
}
