// The people of the office, for use outside the picture of it.
import { useLayoutEffect, useRef } from "react";
import type { Agent, Worker } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { person, PORTRAIT, type Look } from "../office/art/art.ts";
import { dressed } from "../office/christmas.ts";
import { lookOf } from "../office/looks.ts";
import { useHour } from "../ui.tsx";

interface Crop {
  x: number;
  y: number;
  w: number;
  h: number;
}

export function Drawing({ look, crop, scale }: { look: Look; crop?: Crop; scale: number }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { picture } = person(look, "standing");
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
export const Portrait = ({ agent, scale = 1 }: { agent: Agent; scale?: number }) => <Drawing look={lookOf(agent)} crop={HEAD} scale={scale} />;

/** Somebody who stands right in front of you, dressed as they are in the room. */
export function UpClose({ agent }: { agent: Worker }) {
  const { christmas } = useHour(useApp().status?.settings.christmas);
  const look = christmas ? dressed(lookOf(agent), agent.role) : lookOf(agent);
  return <Drawing look={look} crop={{ x: 0, y: 0, w: person(look, "standing").picture.width, h: 46 }} scale={6} />;
}
