// Small pieces shared by everything you can look at closely.
import { memo, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import Markdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import type { Actor, Agent, TaskStatus } from "../shared/types.ts";
import { isChristmas, type ChristmasSetting } from "../shared/theme.ts";
import { ROLE_NAMES } from "./lib/text.ts";

export const TASK_STATUS: Record<TaskStatus, string> = {
  todo: "To do",
  in_progress: "In progress",
  review: "In code review",
  qa: "In QA",
  changes_requested: "Needs fixing",
  merged: "Passed",
  cancelled: "Cancelled",
};

export function Who({ id, agents, start }: { id: Actor; agents: Record<string, Agent>; start?: boolean }) {
  const agent = agents[id];
  if (agent) return <span className="who" title={ROLE_NAMES[agent.role]}>{agent.name}</span>;
  return <span className="who">{id === "user" ? (start ? "You" : "you") : id === "system" ? "compAIny" : "A former colleague"}</span>;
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

const LONG = 600;
/** Starts cut off if it's long, with a button to see all of it. */
export function Long({ text }: { text: string }) {
  const long = text.length > LONG;
  const [all, setAll] = useState(false);
  return (
    <>
      <div className={long && !all ? "clamp" : undefined}><Prose text={text} /></div>
      {long && <button type="button" className="quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all of it"}</button>}
    </>
  );
}

let now = Date.now();
const onTick = (listener: () => void) => {
  now = Date.now();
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

/** From 0 to 24, and whether it's Christmas in the building. */
export function useHour(christmas: ChristmasSetting | undefined) {
  const at = new Date(useNow());
  return { hour: at.getHours() + at.getMinutes() / 60, christmas: isChristmas(christmas ?? "auto", at) };
}

export function Ago({ at }: { at: number }) {
  const current = useNow();
  const minutes = Math.floor((Math.max(current, at) - at) / 60_000);
  const text = minutes < 1 ? "just now" : minutes < 60 ? `${minutes} min ago` : minutes < 1440 ? `${Math.floor(minutes / 60)} h ago` : formatWhen(at);
  return <time dateTime={new Date(at).toISOString()} title={dayAndClock.format(at)}>{text}</time>;
}

export const money = (usd: number) => `$${usd.toFixed(usd > 0 && usd < 100 ? 2 : 0)}`;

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
    <dialog ref={ref} className="confirm" aria-labelledby="confirm-title" onClose={onClose}>
      <h2 id="confirm-title">{title}</h2>
      {children}
      <Problem text={error} />
      <div className="buttons">
        <button type="button" className="plain" autoFocus onClick={onClose}>{no}</button>
        <button type="button" className="ink danger" disabled={busy} onClick={onYes}>{yes}</button>
      </div>
    </dialog>
  );
}
