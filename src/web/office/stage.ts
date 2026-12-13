// A canvas in the art's own pixels that fills its box, redrawn as time goes by.
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

const FRAME_MS = 1000 / 24;

const quiet = () => matchMedia("(prefers-reduced-motion: reduce)");
export const useStill = () =>
  useSyncExternalStore((changed) => {
    quiet().addEventListener("change", changed);
    return () => quiet().removeEventListener("change", changed);
  }, () => quiet().matches);

/** The size of an element, in CSS pixels. */
export function useSize(ref: React.RefObject<HTMLElement | null>) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);
  useLayoutEffect(() => {
    const element = ref.current!;
    const measure = () => setSize({ width: element.clientWidth, height: element.clientHeight });
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    measure();
    return () => observer.disconnect();
  }, [ref]);
  return size;
}

/** Calls the newest `draw` for every frame while the page is in sight. */
export function useFrames(draw: (now: number) => void) {
  const latest = useRef(draw);
  latest.current = draw;
  useEffect(() => {
    let last = 0;
    let frame = requestAnimationFrame(function next(now) {
      frame = requestAnimationFrame(next);
      if (now - last < FRAME_MS - 4) return;
      last = now;
      latest.current(now);
    });
    return () => cancelAnimationFrame(frame);
  }, []);
}

/** True once the pixel letters have loaded, or won't. */
export function useLetters() {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    void document.fonts.load("20px Nook").finally(() => setReady(true));
  }, []);
  return ready;
}
