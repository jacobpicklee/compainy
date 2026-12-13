import { useMemo } from "react";

const COLOURS = ["#ff6f91", "#f6d55c", "#7fcf6a", "#6fb1e6", "#cbb5ea"];

export function Confetti() {
  const bits = useMemo(() => Array.from({ length: 70 }, (_, i) => ({
    left: `${Math.random() * 100}%`, background: COLOURS[i % COLOURS.length], animationDelay: `${Math.random() * 0.7}s`, animationDuration: `${1.8 + Math.random() * 1.4}s`,
  })), []);
  return <div className="confetti" aria-hidden="true">{bits.map((style, i) => <i key={i} style={style} />)}</div>;
}
