// The people of the office, for use outside the picture of it.
import { useLayoutEffect, useRef } from "react";
import type { Agent } from "../../shared/types.ts";
import { person, PORTRAIT } from "../office/art/art.ts";
import { lookOf } from "../office/looks.ts";

interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

function Drawing({ agent, crop, scale }: { agent: Agent; crop?: Crop; scale: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { picture } = person(lookOf(agent), "standing");
  const { x, y, w, h } = crop ?? { x: 0, y: 0, w: picture.width, h: picture.height };
  useLayoutEffect(() => {
    const pen = ref.current!.getContext("2d")!;
    pen.clearRect(0, 0, w, h);
    pen.drawImage(picture, -x, -y);
  }, [picture, x, y, w, h]);
  return <canvas ref={ref} className="face" width={w} height={h} style={{ width: w * scale, height: h * scale }} aria-hidden="true" />;
}

const HEAD: Crop = { x: PORTRAIT.x, y: PORTRAIT.y, w: PORTRAIT.size, h: PORTRAIT.size };
/** Head and shoulders. */
export const Portrait = ({ agent, scale = 1 }: { agent: Agent; scale?: number }) => <Drawing agent={agent} crop={HEAD} scale={scale} />;

/** Somebody who stands right in front of you. */
export const UpClose = ({ agent }: { agent: Agent }) => <Drawing agent={agent} crop={{ x: 0, y: 0, w: person(lookOf(agent), "standing").picture.width, h: 46 }} scale={6} />;
