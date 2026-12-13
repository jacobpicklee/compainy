// Small pieces shared by every screen.
import { memo, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Actor, Agent, Role, TaskStatus } from "../shared/types.ts";

export const ROLE_NAMES: Record<Role, string> = {
  pm: "Project Manager",
  architect: "Architect",
  senior_dev: "Senior Developer",
  junior_dev: "Junior Developer",
  qa: "QA",
};
const ROLE_ORDER = Object.keys(ROLE_NAMES) as Role[];
export const byRole = (a: Agent, b: Agent) => ROLE_ORDER.indexOf(a.role) - ROLE_ORDER.indexOf(b.role);

export const TASK_STATUS: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  qa: "In QA",
  changes_requested: "Needs fixing",
  merged: "Passed",
  cancelled: "Cancelled",
};

// ---- People ----------------------------------------------------------------

const FACE = ["..HHHHHH..", ".HHHHHHHH.", ".HHSSSSHH.", ".HSSSSSSH.", ".HSESSESH.", "..SSSSSS..", "..SSMMSS..", "...SSSS...", ".CCCCCCCC.", "CCCCCCCCCC"];
const HAIR_STYLES = [
  FACE.slice(0, 5),
  ["...HHHHHH.", "..HHHHHHH.", "..HHHSSSS.", "..SSSSSSS.", "..SESSES.."],
  [".HH....HH.", ".HHHHHHHH.", "..HSSSSH..", "..SSSSSS..", "..SESSES.."],
  ["..HHHHHH..", ".HHHHHHHH.", "HHHSSSSHHH", "HHSSSSSSHH", "HHSESSESHH"],
];
const HAIR = ["#5b3a29", "#2b2730", "#c98a3c", "#a8452c", "#8d8a86"];
const SKIN = ["#f1c7a3", "#c98d62", "#8a5a3c", "#e3ad84"];

/** A tiny pixel portrait. Free agents have their eyes closed. */
export function Portrait({ agent, size = 40 }: { agent: Agent; size?: number }) {
  const seed = Math.abs(Math.trunc(agent.spriteSeed));
  const colour: Record<string, string> = {
    H: HAIR[seed % HAIR.length]!,
    S: SKIN[(seed * 3 + (seed >> 2)) % SKIN.length]!,
    E: agent.activity.state === "idle" ? "#00000040" : "#231c1a",
    M: "#00000038",
    C: "var(--role)",
  };
  const rows = [...HAIR_STYLES[(seed + (seed >> 3)) % HAIR_STYLES.length]!, ...FACE.slice(5)];
  return (
    <svg className={`portrait role-${agent.role}`} viewBox="0 0 10 10" width={size} height={size} shapeRendering="crispEdges" aria-hidden="true">
      {rows.flatMap((row, y) =>
        [...row].flatMap((pixel, x) => {
          if (pixel === ".") return [];
          const dot = <rect key={`${x},${y}`} x={x} y={y} width="1" height="1" fill={colour[pixel]} />;
          // Eyes and mouth are see-through, so put skin behind them.
          return pixel === "E" || pixel === "M" ? [<rect key={`s${x},${y}`} x={x} y={y} width="1" height="1" fill={colour.S} />, dot] : [dot];
        }),
      )}
    </svg>
  );
}

/** A name in its role's colour. */
export function Who({ id, agents, start }: { id: Actor; agents: Record<string, Agent>; start?: boolean }) {
  const agent = agents[id];
  if (agent) return <span className={`who role-${agent.role}`} title={ROLE_NAMES[agent.role]}>{agent.name}</span>;
  return <span className="who other">{id === "user" ? (start ? "You" : "you") : id === "system" ? "compAIny" : "A former colleague"}</span>;
}

// ---- Text ------------------------------------------------------------------

/** Agents write this text, so it never loads anything or runs HTML. */
const MARKDOWN: Components = {
  a: ({ href, children }) =>
    /^(https?:|mailto:)/i.test(href ?? "") ? <a href={href} target="_blank" rel="noreferrer noopener">{children}</a> : <span>{children}</span>,
  img: ({ alt }) => <span className="no-image">[Picture not shown{alt ? `: ${alt}` : ""}]</span>,
  h1: ({ children }) => <h3>{children}</h3>,
  h2: ({ children }) => <h3>{children}</h3>,
  h3: ({ children }) => <h4>{children}</h4>,
  h4: ({ children }) => <h5>{children}</h5>,
  table: ({ children }) => <div className="table-scroll" tabIndex={0} role="group" aria-label="Table"><table>{children}</table></div>,
};

export const Prose = memo(function Prose({ text }: { text: string }) {
  return (
    <div className="prose">
      <Markdown remarkPlugins={[remarkGfm]} components={MARKDOWN}>{text}</Markdown>
    </div>
  );
});

let now = Date.now();
const onTick = (listener: () => void) => {
  const timer = setInterval(() => {
    now = Date.now();
    listener();
  }, 20_000);
  return () => clearInterval(timer);
};

const clock = new Intl.DateTimeFormat(undefined, { hour: "numeric", minute: "2-digit" });
const dayAndClock = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" });

/** "14:30" today, with the day otherwise. */
export const formatWhen = (at: number) =>
  (new Date(at).toDateString() === new Date().toDateString() ? clock : dayAndClock).format(at);

/** The time, updated every 20 seconds. */
export const useNow = () => useSyncExternalStore(onTick, () => now);

export function Ago({ at }: { at: number }) {
  const current = useNow();
  const minutes = Math.floor((Math.max(current, at) - at) / 60_000);
  const text = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : formatWhen(at);
  return <time dateTime={new Date(at).toISOString()} title={dayAndClock.format(at)}>{text}</time>;
}

export const money = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 100 ? 2 : 0)}`;
export const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

// ---- Doing things ----------------------------------------------------------

/** Runs one request at a time and keeps its error for showing next to the button. */
export function useAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const running = useRef(false);
  const run = async (work: () => Promise<void>) => {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    setError(null);
    try {
      await work();
    } catch (problem) {
      setError(problem instanceof Error ? problem.message : String(problem));
    } finally {
      running.current = false;
      setBusy(false);
    }
  };
  return { busy, error, run };
}

/** Text that survives updates, leaving the page and a reload, until it's sent. */
export function useDraft(key: string) {
  const [text, setText] = useState(() => sessionStorage.getItem(key) ?? "");
  const set = (value: string) => {
    setText(value);
    if (value) sessionStorage.setItem(key, value);
    else sessionStorage.removeItem(key);
  };
  return [text, set] as const;
}

export const Problem = ({ text }: { text: string | null }) => (text ? <p className="problem" role="alert">{text}</p> : null);

/** Command or Control and Enter sends the form around a text box. */
export const sendOnEnter = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.key === "Enter" && (event.metaKey || event.ctrlKey)) {
    event.preventDefault();
    event.currentTarget.form?.requestSubmit();
  }
};

export function Confirm({ open, title, children, yes, no, busy, error, onYes, onClose }: {
  open: boolean; title: string; children: ReactNode; yes: string; no: string; busy: boolean; error: string | null;
  onYes: () => void; onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    if (open) ref.current?.showModal();
    else ref.current?.close();
  }, [open]);
  return (
    <dialog ref={ref} className="box" aria-labelledby="confirm-title" onClose={onClose}>
      <h2 id="confirm-title">{title}</h2>
      {children}
      <Problem text={error} />
      <div className="buttons">
        <button type="button" autoFocus onClick={onClose}>{no}</button>
        <button type="button" className="danger" disabled={busy} onClick={onYes}>{yes}</button>
      </div>
    </dialog>
  );
}

/** A whole screen that has nothing to show but a message. */
export const Notice = ({ title, children }: { title: string; children?: ReactNode }) => (
  <div className="box notice">
    <h2>{title}</h2>
    {children}
  </div>
);
