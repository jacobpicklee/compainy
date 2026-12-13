// The front of the building. Every floor is a company, and a button to go there.
import { useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { crisp } from "./layout.ts";
import { useFrames, useLetters, useSize, useStill } from "./stage.ts";
import { planStreet, streetHeight, StreetPainter, type Storey } from "./street.ts";

const NARROWEST = 226;

export function Building({ storeys, hour, christmas, entering, labelOf, onFloor }: {
  storeys: Storey[]; hour: number; christmas: boolean;
  /** The floor that's being entered. */
  entering: string | null;
  labelOf(id: string): string;
  onFloor(id: string): void;
}) {
  const box = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const size = useSize(box);
  const still = useStill();
  const letters = useLetters();
  const [hover, setHover] = useState<string | null>(null);
  const painter = useRef<StreetPainter>(null);
  painter.current ??= new StreetPainter();

  const ids = storeys.map(({ id }) => id).join(" ");
  const least = streetHeight(storeys.length + 1);
  const density = devicePixelRatio;
  // As large as fits, but never so small that you can't see who's in. Then it scrolls.
  const across = size ? size.width / NARROWEST : 1;
  const scale = size ? crisp(Math.min(across, Math.max((size.height / least) * 1.05, 1.5)), density) : 1;
  const street = useMemo(
    () => (size ? planStreet(Math.ceil(size.width / scale), Math.max(least, Math.ceil(size.height / scale)), ids ? ids.split(" ") : []) : null),
    [size, scale, least, ids],
  );
  useLayoutEffect(() => void box.current?.scrollTo(0, box.current.scrollHeight), [street]);

  useFrames((now) => {
    const pen = canvas.current?.getContext("2d");
    if (pen && street && letters) painter.current!.paint(pen, street, storeys, { hour, christmas, hover, still }, now);
  });

  let camera: CSSProperties = {};
  const target = street?.floors.find(({ id }) => id === entering)?.box;
  if (target) camera = { transformOrigin: `${(target.x + target.w / 2) * scale}px ${(target.y + target.h / 2) * scale}px`, transform: "scale(3.2)" };
  return (
    <div ref={box} className={entering ? "street entering" : "street"}>
      {street && (
        <div className="street-camera" style={{ width: size!.width, height: street.h * scale, ...camera }}>
          <canvas ref={canvas} width={street.w} height={street.h} style={{ width: street.w * scale, height: street.h * scale }} aria-hidden="true" />
          {street.floors.map(({ id, box: { x, y, w, h } }) => (
            <button
              key={id} type="button" className="hotspot" data-floor={id} aria-label={labelOf(id)} onClick={() => onFloor(id)}
              style={{ left: x * scale, top: y * scale, width: w * scale, height: h * scale }}
              onPointerEnter={() => setHover(id)} onPointerLeave={() => setHover(null)} onBlur={() => setHover(null)}
              onFocus={(event) => event.target.matches(":focus-visible") && setHover(id)}
            />
          ))}
        </div>
      )}
    </div>
  );
}
