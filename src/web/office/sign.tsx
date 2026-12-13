// A paper sign that hangs in the world, for what nobody comes to tell.
import type { CSSProperties } from "react";

export interface Sign {
  /** A few words. */
  text: string;
  /** What a screen reader says. */
  label: string;
  onClick(): void;
}

export const Notice = ({ sign, style, className = "" }: { sign: Sign; style?: CSSProperties; className?: string }) => (
  <button type="button" className={`sign ${className}`} style={style} aria-label={sign.label} onClick={sign.onClick}>{sign.text}</button>
);

/** Fingers need more room than the drawing of a light switch. */
export const leastTarget = () => (matchMedia("(pointer: coarse)").matches ? 44 : 24);
