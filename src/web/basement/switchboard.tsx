// The switchboard: every program that's running, and pulling its plug.
import { useEffect, useRef, useState } from "react";
import type { Process, ProcessDetail } from "../../shared/basement.ts";
import { quit } from "../lib/basement-actions.ts";
import { memory, NAMELESS, percent, processKey, rate } from "../lib/basement-text.ts";
import { basement as api } from "../lib/api.ts";
import { Near } from "../near/near.tsx";
import { BACK, Became, useAct, useBasement, type Close } from "./shared.tsx";

const SORTS = [
  { id: "cpu", name: "CPU", value: (p: Process) => p.cpu, text: (p: Process) => percent(p.cpu) },
  { id: "memory", name: "Memory", value: (p: Process) => p.memory, text: (p: Process) => memory(p.memory) },
  { id: "disk", name: "Disk", value: (p: Process) => p.disk, text: (p: Process) => (p.disk ? rate(p.disk) : "–") },
  { id: "energy", name: "Energy", value: (p: Process) => p.energy ?? 0, text: (p: Process) => p.energy?.toFixed(1) ?? "–" },
] as const;

export function Switchboard({ close }: Close) {
  const { state } = useBasement();
  const [sort, setSort] = useState<(typeof SORTS)[number]["id"]>("memory");
  const [open, setOpen] = useState<string | null>(null);
  /** What was just quit, until the next look at the Mac leaves it out. */
  const [gone, setGone] = useState<ReadonlySet<string>>(new Set());
  const act = useAct();
  const by = SORTS.find(({ id }) => id === sort)!;
  // Nothing moves under the pointer while a plug is looked at closely.
  const order = useRef<string[]>([]);
  const here = state.processes.filter((process) => !gone.has(processKey(process)));
  const shown = [...here].sort((a, b) => by.value(b) - by.value(a));
  const frozen = open !== null && here.some((process) => processKey(process) === open);
  if (frozen) {
    const place = (process: Process) => (order.current.indexOf(processKey(process)) + 1 || Infinity);
    shown.sort((a, b) => (place(a) === place(b) ? 0 : place(a) - place(b)));
  }
  order.current = shown.map(processKey);
  const most = Math.max(1e-9, ...shown.map(by.value));
  const pull = (process: Process, force: boolean) =>
    act.act([quit(process, force)], { done: () => { setGone(new Set([...gone, processKey(process)])); setOpen(null); } });
  return (
    <Near
      kind="switchboard" label="The switchboard" close={close} back={BACK}
      head={
        <>
          <h2>The switchboard</h2>
          <p className="help">Every plug is a program. A lamp burns brighter the harder it works.</p>
          <div className="filter brass" role="group" aria-label="Sort by">
            {SORTS.map(({ id, name }) => <button key={id} type="button" aria-pressed={id === sort} onClick={() => { setSort(id); setOpen(null); }}>{name}</button>)}
          </div>
        </>
      }
      foot={act.error || act.order ? <Became act={act} /> : undefined}
    >
      {shown.length === 0 && <p className="empty">Nobody has counted the plugs yet.</p>}
      <ul className="plugs">
        {shown.map((process) => {
          const key = processKey(process);
          const expanded = open === key;
          return (
            <li key={key} data-open={expanded || undefined}>
              <button type="button" className="plug" aria-expanded={expanded} onClick={() => { setOpen(expanded ? null : key); act.forget(); }}>
                <i className="lamp" style={{ opacity: 0.25 + (by.value(process) / most) * 0.75 }} aria-hidden="true" />
                <span className="plug-name">{process.name || NAMELESS}{process.kind === "system" && <span className="help"> · macOS</span>}</span>
                <b>{by.text(process)}</b>
              </button>
              {expanded && <Plug process={process} busy={act.busy} pull={(force) => pull(process, force)} />}
            </li>
          );
        })}
      </ul>
    </Near>
  );
}

function Plug({ process, busy, pull }: { process: Process; busy: boolean; pull(force: boolean): void }) {
  const [sure, setSure] = useState(false);
  const [detail, setDetail] = useState<ProcessDetail | null>(null);
  useEffect(() => {
    if (!process.measured) return;
    let here = true;
    // It's only a bit more to read, so without it there is no complaint. The pid may be another program's by now.
    api.process(process.pid).then((more) => here && more.startedAt === process.startedAt && setDetail(more), () => {});
    return () => void (here = false);
  }, [process.pid, process.startedAt, process.measured]);
  const ports = [...new Set(detail?.ports.map(({ port }) => port))];
  return (
    <div className="plug-detail">
      {process.path && <p className="path">{process.path}</p>}
      {detail?.cwd && <p className="help">Works in <span className="path">{detail.cwd}</span></p>}
      {process.parents.length > 0 && <p className="help">Started by {process.parents.join(" ← ")}</p>}
      <p className="help">
        CPU {percent(process.cpu)} · memory {memory(process.memory)}
        {process.idleHours !== null && process.idleHours >= 1 && ` · not used for ${Math.round(process.idleHours)} h`}
        {ports.length > 0 && ` · listens on ${ports.join(", ")}`}
        {detail?.signedBy && ` · signed by ${detail.signedBy}`}
      </p>
      {process.protected ? (
        <p className="tag">Do not unplug: {process.protected.reason}</p>
      ) : !process.measured ? (
        <p className="help">macOS doesn't let anyone measure these one by one.</p>
      ) : sure ? (
        <div className="buttons">
          <span>Force quit loses anything unsaved in {process.name || "it"}.</span>
          <button type="button" className="ink danger" disabled={busy} onClick={() => pull(true)}>{busy ? "Quitting…" : "Force quit"}</button>
          <button type="button" className="quiet" onClick={() => setSure(false)}>Never mind</button>
        </div>
      ) : (
        <div className="buttons">
          <button type="button" className="ink" disabled={busy} onClick={() => pull(false)}>{busy ? "Quitting…" : "Quit"}</button>
          <button type="button" className="plain" disabled={busy} onClick={() => setSure(true)}>Force quit</button>
        </div>
      )}
    </div>
  );
}
