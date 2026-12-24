// What the basement's panels share: its state, little charts, the password, and asking the server for something.
import { createContext, useContext, useLayoutEffect, useRef, useState, type RefObject } from "react";
import type { ActionRequest, ActRequest, MetricsHistory, WorkOrder } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { isJust, outcome } from "../lib/basement-actions.ts";
import type { BasementConnection } from "../lib/basement-live.ts";
import type { BasementState } from "../lib/basement.ts";
import { linesOf, RANGES, topOf } from "../lib/basement-text.ts";
import { Link, urls } from "../lib/router.tsx";
import { Problem, useAction } from "../ui.tsx";

export interface Close {
  /** Puts it back. */
  close(): void;
}
export const BACK = "Back to the basement";

const BasementContext = createContext<{ state: BasementState; live: BasementConnection } | null>(null);
export const BasementProvider = BasementContext.Provider;
export const useBasement = () => useContext(BasementContext)!;

// ---- Asking for something --------------------------------------------------

/** Runs what the owner clicked, and says what became of it. */
export function useAct() {
  const { live } = useBasement();
  const { busy, error, run } = useAction();
  const [order, setOrder] = useState<WorkOrder | null>(null);
  /** `password` empties its field and gives the bytes, for what only root can do. */
  const act = (items: ActionRequest[], { password, override, done }: { password?: () => Uint8Array; override?: boolean; done?: (order: WorkOrder) => void } = {}) =>
    run(async () => {
      setOrder(null);
      const secret = password?.();
      try {
        const body: ActRequest = override ? { items, override } : { items };
        let answer = await api.act(body);
        live.put({ type: "basement.order", order: answer });
        // The owner has typed it for exactly this, so it doesn't have to wait on the help desk.
        if (secret && answer.state === "pending" && answer.admin && isJust(answer, items)) {
          answer = await api.approveAsAdmin(answer.id, secret, answer.rev);
          live.put({ type: "basement.order", order: answer });
        }
        setOrder(answer);
        if (outcome(answer) === "done") done?.(answer);
      } finally {
        secret?.fill(0);
      }
    });
  return { busy, error, act, order, forget: () => setOrder(null) };
}
export type Act = ReturnType<typeof useAct>;

/** What became of a click, next to where it was. Something that went well shows by itself, unless there are words for it. */
export function Became({ act: { error, order: first }, done }: { act: Pick<Act, "error" | "order">; done?: string }) {
  const { state } = useBasement();
  if (error) return <Problem text={error} />;
  if (!first) return null;
  // It may have gone on since.
  const order = state.orders.find(({ id, rev }) => id === first.id && rev >= first.rev) ?? first;
  const results = [...new Set(order.items.flatMap(({ result }) => result ?? []))].join(". ");
  switch (outcome(order)) {
    case "done": return <p role="status" className="became">{done ?? (results || "Done.")}</p>;
    case "running": return <p role="status" className="became">Under way…</p>;
    case "waits": return <p role="status" className="became">This needs a closer look first, so it's a work order now. <Link to={urls.basement("orders")}>See it on the help desk</Link></p>;
    case "failed": return <Problem text={results || "That didn't work. The logbook says more."} />;
  }
}

// ---- The admin password ----------------------------------------------------

/**
 * The password is only ever in its field: not in React's state, where a copy of every version
 * of it would stay behind. Taking it empties the field.
 */
export function usePassword() {
  const field = useRef<HTMLInputElement>(null);
  const [typed, setTyped] = useState(false);
  const take = () => {
    const bytes = new TextEncoder().encode(field.current?.value ?? "");
    if (field.current) field.current.value = "";
    setTyped(false);
    return bytes;
  };
  return { field, typed, setTyped, take };
}

/** Used once for this one thing, then forgotten. */
export function Password({ password: { field, setTyped } }: { password: { field: RefObject<HTMLInputElement | null>; setTyped(typed: boolean): void } }) {
  return (
    <label className="password">
      Your Mac's admin password
      <input ref={field} type="password" autoComplete="off" onInput={(event) => setTyped(event.currentTarget.value !== "")} />
      <span className="help">Used once for this, then forgotten. Never kept, never on Discord, never shown to the tech.</span>
    </label>
  );
}

// ---- Drawing ---------------------------------------------------------------

/** Lines in big pixels, like the rest of the building. */
function drawLines(pen: CanvasRenderingContext2D, lines: { x: number; y: number }[][], w: number, h: number, colour: string, fill: string) {
  pen.clearRect(0, 0, w, h);
  const place = ({ x, y }: { x: number; y: number }) => [Math.round(x * (w - 1)), Math.round(h - 2 - y * (h - 3))] as const;
  for (const line of lines) {
    pen.fillStyle = fill;
    line.forEach((point, i) => {
      const [x, y] = place(point);
      const end = i + 1 < line.length ? place(line[i + 1]!)[0] : x + 1;
      if (end > x) pen.fillRect(x, y, end - x, h - y);
    });
    pen.fillStyle = colour;
    if (line.length === 1) pen.fillRect(...place(line[0]!), 1, 1);
    for (let i = 0; i < line.length - 1; i++) {
      const [x0, y0] = place(line[i]!), [x1, y1] = place(line[i + 1]!);
      const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
      for (let s = 0; s <= steps; s++) pen.fillRect(Math.round(x0 + ((x1 - x0) * s) / steps), Math.round(y0 + ((y1 - y0) * s) / steps), 1, 1);
    }
  }
}

function useLines(history: MetricsHistory, metrics: BasementState["metrics"], draw: (pen: CanvasRenderingContext2D, lines: { x: number; y: number }[][]) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const ms = RANGES.find(({ id }) => id === history.range)!.ms;
    // The newest point is at the right edge, unless it's old: then the Mac was asleep, or the server off.
    const newest = history.points.at(-1)?.at ?? metrics.at;
    const to = metrics.at - newest < history.step * 2 ? newest : metrics.at;
    draw(ref.current!.getContext("2d")!, linesOf(history, to - ms, to, topOf(history, metrics)));
  }, [history, metrics.memory.total, metrics.disk.total]);
  return ref;
}

export function Sparkline({ history, metrics, label }: { history: MetricsHistory; metrics: BasementState["metrics"]; label: string }) {
  const ref = useLines(history, metrics, (pen, lines) => drawLines(pen, lines, pen.canvas.width, pen.canvas.height, "#a8f0c0", "#a8f0c030"));
  return <canvas ref={ref} className="sparkline" width={60} height={18} role="img" aria-label={label} />;
}

/** The big chart on the oscilloscope: a grid, the line, and a glow. */
export function Chart({ history, metrics, label }: { history: MetricsHistory; metrics: BasementState["metrics"]; label: string }) {
  const ref = useLines(history, metrics, (pen, lines) => {
    const { width: w, height: h } = pen.canvas;
    drawLines(pen, lines, w, h, "#ffcf6a", "#ffb84a22");
    pen.fillStyle = "#ffb84a24";
    for (let x = 0; x < w; x += 20) pen.fillRect(x, 0, 1, h);
    for (let y = h - 1; y > 0; y -= 16) pen.fillRect(0, y, w, 1);
  });
  return <canvas ref={ref} className="chart" width={240} height={96} role="img" aria-label={label} />;
}
