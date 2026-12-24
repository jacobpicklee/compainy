// What the basement's panels share: little charts, numbers in words, and writing down what happened.
import { useLayoutEffect, useRef, useState } from "react";
import { bytes, percent, rate, update, type AuditRow, type Basement, type Happening, type Series } from "./sample.ts";
import { go, type Thing } from "./where.ts";

export interface Close {
  close(): void;
}

export const BACK = "Back to the basement";

/** Goes somewhere else in the mockup. */
export { go as goTo } from "./where.ts";

/** The time now, as the logbook writes it. */
export const clock = () => new Date().toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

let count = 0;
const id = (prefix: string) => `${prefix}-${Date.now().toString(36)}-${++count}`;

/** Writes something on the printer's paper and in the logbook at once. */
export function note(happening: Omit<Happening, "id" | "at">, audit?: Omit<AuditRow, "id" | "at">) {
  const at = clock();
  update((now) => ({
    happenings: [...now.happenings, { ...happening, id: id("h"), at }],
    audit: audit ? [{ ...audit, id: id("a"), at }, ...now.audit] : now.audit,
  }));
}

// ---- Numbers ---------------------------------------------------------------

const THERMAL = ["Cool", "Warm", "Hot", "Too hot"] as const;

/** What a series is now, in words. */
export function valueOf(series: Series["id"], { metrics: m }: Basement): string {
  switch (series) {
    case "cpu": return percent(m.cpu);
    case "memory": return `${bytes(m.memory.used)} of ${bytes(m.memory.total)}`;
    case "swap": return bytes(m.swap.used);
    case "disk": return `${bytes(m.disk.free)} free`;
    case "network": return `↓ ${rate(m.network.down)} ↑ ${rate(m.network.up)}`;
    case "gpu": return percent(m.gpu);
    case "thermal": return THERMAL[["nominal", "fair", "serious", "critical"].indexOf(m.thermal)] ?? "Cool";
    case "self": return bytes(m.self);
  }
}

/** A point of a series in its own unit. */
export function inUnit(series: Series, share: number): string {
  if (series.id === "thermal") return THERMAL[Math.min(3, Math.floor(share * 4))]!;
  const value = share * series.top;
  if (series.unit === "%") return `${Math.round(value)}%`;
  if (series.unit === "GB") return `${value.toFixed(1)} GB`;
  if (series.unit === "MB") return `${Math.round(value)} MB`;
  if (series.unit === "MB/s") return `${value.toFixed(1)} MB/s`;
  return value.toFixed(1);
}

/** Which series a thing in the room shows. */
export const SERIES_OF: Record<string, Series["id"]> = {
  racks: "cpu", tank: "memory", bucket: "swap", shelves: "disk", tube: "network", thermometer: "thermal", self: "self",
};
/** And the other way round. */
export const THING_OF: Record<Series["id"], Thing> = {
  cpu: "racks", memory: "tank", swap: "bucket", disk: "shelves", network: "tube", gpu: "racks", thermal: "thermometer", self: "self",
};

/** The series the history should open on, when something other than the room asks. */
export let wanted: Series["id"] | null = null;
export const want = (series: Series["id"]) => {
  wanted = series;
  go(THING_OF[series]);
};
export const takeWanted = () => {
  const series = wanted;
  wanted = null;
  return series;
};

export const RANGES = [
  { id: "5m", name: "5 min", last: "the last 5 minutes" }, { id: "1h", name: "1 hour", last: "the last hour" },
  { id: "24h", name: "24 hours", last: "the last 24 hours" }, { id: "7d", name: "7 days", last: "the last 7 days" },
  { id: "30d", name: "30 days", last: "the last 30 days" }, { id: "90d", name: "90 days", last: "the last 90 days" },
] as const;
export type Range = (typeof RANGES)[number]["id"];

/** Pretend history: the sample's last hour, stretched or roughened for other ranges. */
export function history(series: Series, range: Range): number[] {
  const { points } = series;
  const last = points.at(-1)!;
  if (range === "1h") return points;
  if (range === "5m") return Array.from({ length: 60 }, (_, i) => {
    const at = points.length - 6 + (i / 59) * 5;
    const a = points[Math.floor(at)]!, b = points[Math.min(points.length - 1, Math.ceil(at))]!;
    return a + (b - a) * (at % 1);
  });
  const index = RANGES.findIndex(({ id }) => id === range);
  const seed = series.id.length * 7 + index * 13;
  const mean = points.reduce((sum, p) => sum + p, 0) / points.length;
  return Array.from({ length: 90 }, (_, i) => {
    const t = i / 89;
    const swing = 0.04 + index * 0.025;
    // Disk only fills up, slowly.
    const trend = series.id === "disk" ? (1 - t) * 0.03 * index : 0;
    const value = mean + trend + swing * (Math.sin(seed + t * (12 + index * 9)) * 0.55 + Math.sin(seed * 2.3 + t * (41 + index * 17)) * 0.45);
    return i === 89 ? last : Math.min(1, Math.max(0, value));
  });
}

// ---- Drawing ---------------------------------------------------------------

/** A line in big pixels, like the rest of the building. */
function drawLine(pen: CanvasRenderingContext2D, points: number[], w: number, h: number, colour: string, fill?: string) {
  pen.clearRect(0, 0, w, h);
  const y = (p: number) => Math.round((h - 2) - p * (h - 3));
  const x = (i: number) => Math.round((i / Math.max(1, points.length - 1)) * (w - 1));
  if (fill) {
    pen.fillStyle = fill;
    for (let i = 0; i < points.length; i++) {
      const x0 = x(i), x1 = i + 1 < points.length ? x(i + 1) : w;
      pen.fillRect(x0, y(points[i]!), Math.max(1, x1 - x0), h - y(points[i]!));
    }
  }
  pen.fillStyle = colour;
  for (let i = 0; i < points.length - 1; i++) {
    const [x0, y0, x1, y1] = [x(i), y(points[i]!), x(i + 1), y(points[i + 1]!)];
    const steps = Math.max(Math.abs(x1 - x0), Math.abs(y1 - y0), 1);
    for (let s = 0; s <= steps; s++) pen.fillRect(Math.round(x0 + ((x1 - x0) * s) / steps), Math.round(y0 + ((y1 - y0) * s) / steps), 1, 1);
  }
}

export function Sparkline({ points, colour = "currentColor", label }: { points: number[]; colour?: string; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const pen = canvas.getContext("2d")!;
    const ink = colour === "currentColor" ? getComputedStyle(canvas).color : colour;
    drawLine(pen, points, canvas.width, canvas.height, ink, `${ink.startsWith("#") ? ink : "#a8f0c0"}30`);
  }, [points, colour]);
  return <canvas ref={ref} className="sparkline" width={60} height={18} role="img" aria-label={label} />;
}

/** The big chart on the oscilloscope: a grid, the line, and a glow. */
export function Chart({ points, label }: { points: number[]; label: string }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useLayoutEffect(() => {
    const canvas = ref.current!;
    const pen = canvas.getContext("2d")!;
    const { width: w, height: h } = canvas;
    drawLine(pen, points, w, h, "#ffcf6a", "#ffb84a22");
    pen.fillStyle = "#ffb84a24";
    for (let x = 0; x < w; x += 20) pen.fillRect(x, 0, 1, h);
    for (let y = h - 1; y > 0; y -= 16) pen.fillRect(0, y, w, 1);
  }, [points]);
  return <canvas ref={ref} className="chart" width={240} height={96} role="img" aria-label={label} />;
}

export const Meter = ({ share, label }: { share: number; label: string }) => (
  <div className="meter" role="img" aria-label={`${label}: ${Math.round(share * 100)}%`}><i style={{ width: `${Math.min(1, share) * 100}%` }} /></div>
);

/** The admin password: used once for this one thing, then forgotten. */
export function Password({ value, onChange, id: fieldId }: { value: string; onChange(value: string): void; id: string }) {
  return (
    <label className="password">
      Your Mac's admin password
      <input id={fieldId} type="password" autoComplete="current-password" value={value} onChange={(event) => onChange(event.target.value)} />
      <span className="help">Used once for this, then forgotten. Never kept, never on Discord, never shown to the tech.</span>
    </label>
  );
}

/** Text that appears letter by letter, as the tech types it. */
export function useTyping() {
  const [text, setText] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);
  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };
  const start = (full: string, done: (text: string) => void) => {
    stop();
    let at = 0;
    setText("");
    timer.current = setInterval(() => {
      at = Math.min(full.length, at + 2 + Math.floor(Math.random() * 3));
      setText(full.slice(0, at));
      if (at >= full.length) {
        stop();
        setText(null);
        done(full);
      }
    }, 40);
  };
  const cut = () => {
    stop();
    const said = text;
    setText(null);
    return said;
  };
  return { text, start, cut };
}
