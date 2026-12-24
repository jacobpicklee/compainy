// The cables up to the floors: what nobody down here may touch, what might belong to it too,
// and what was stopped because of it.
import { useState } from "react";
import type { Guarded, Refusal, Suggested } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { GUARDS } from "../lib/basement-text.ts";
import { Near } from "../near/near.tsx";
import { Ago, Problem, useAction } from "../ui.tsx";
import { BACK, Became, useAct, useBasement, type Close } from "./shared.tsx";

/** Suggestions that got a "No". The server doesn't ask again on its own, so this browser remembers it. */
const NOT_MINE = "basement.notMine";
function notMine(): string[] {
  try {
    const kept: unknown = JSON.parse(localStorage.getItem(NOT_MINE) ?? "[]");
    return Array.isArray(kept) ? kept.filter((id) => typeof id === "string") : [];
  } catch {
    return [];
  }
}

export function Cables({ close }: Close) {
  const { state: { guarded, suggested, refusals } } = useBasement();
  const [no, setNo] = useState(notMine);
  const asked = suggested.filter(({ id }) => !no.includes(id));
  const refuse = (id: string) => {
    const next = [...no, id].slice(-100);
    localStorage.setItem(NOT_MINE, JSON.stringify(next));
    setNo(next);
  };
  return (
    <Near
      kind="tags" label="What's protected" close={close} back={BACK}
      head={<><h2>Do not unplug</h2><p className="help">Each cable runs up to something nobody in the basement may stop, delete or turn off: not the tech, not a rule, not Discord.</p></>}
    >
      <div className="fields">
        {guarded.length === 0 && <p className="help">No cables yet.</p>}
        <ul className="labels">{guarded.map((one) => <Label key={one.id} one={one} />)}</ul>
        {asked.length > 0 && <h3>Is this yours too?</h3>}
        {asked.map((one) => <Question key={one.id} one={one} no={() => refuse(one.id)} />)}
        <Add />
        <h3>Stopped lately</h3>
        {refusals.length === 0 && <p className="help">Nothing.</p>}
        {[...refusals].reverse().map((one) => <Stopped key={one.id} one={one} />)}
      </div>
    </Near>
  );
}

function Label({ one }: { one: Guarded }) {
  const [sure, setSure] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <li data-to={one.to}>
      <span className="label-kind">{one.manual ? "Added by you" : GUARDS[one.to]}</span>
      <b>{one.name}</b>
      <span className="help">{one.why}</span>
      <Problem text={error} />
      {one.manual && (sure ? (
        <span className="buttons">
          <button type="button" className="quiet" disabled={busy} onClick={() => run(async () => void (await api.unguard(one.id)))}>Take it off</button>
          <button type="button" className="quiet" onClick={() => setSure(false)}>Keep it</button>
        </span>
      ) : <button type="button" className="quiet" aria-label={`Take the label off ${one.name}…`} onClick={() => setSure(true)}>Take the label off…</button>)}
    </li>
  );
}

function Question({ one, no }: { one: Suggested; no(): void }) {
  const { busy, error, run } = useAction();
  return (
    <div className="labels-question">
      <p><b>{one.name}</b> · <span className="help">{one.why}</span></p>
      <Problem text={error} />
      <div className="buttons">
        <button type="button" className="ink" disabled={busy} onClick={() => run(async () => void (await api.guard({ confirm: one.id })))}>Yes, protect it</button>
        <button type="button" className="quiet" disabled={busy} onClick={no}>No</button>
      </div>
    </div>
  );
}

const WAYS = { path: { name: "A file or folder", example: "~/Projects/pedal" }, bundleId: { name: "An app", example: "com.example.App" }, label: { name: "A startup item", example: "com.example.helper" } } as const;

/** A label of the owner's own. */
function Add() {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState("");
  const [way, setWay] = useState<keyof typeof WAYS>("path");
  const [where, setWhere] = useState("");
  const { busy, error, run } = useAction();
  if (!open) return <button type="button" className="quiet add-label" onClick={() => setOpen(true)}>Protect something else…</button>;
  return (
    <form
      className="labels-question"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          await api.guard({ add: { name: name.trim(), [way]: where.trim() } });
          setOpen(false);
          setName("");
          setWhere("");
        });
      }}
    >
      <label>What it is<input value={name} required maxLength={80} autoFocus onChange={(event) => setName(event.target.value)} /></label>
      <div className="agent-fields">
        <label>Found by<select value={way} onChange={(event) => setWay(event.target.value as keyof typeof WAYS)}>{Object.entries(WAYS).map(([id, { name }]) => <option key={id} value={id}>{name}</option>)}</select></label>
        <label>{{ path: "Its path", bundleId: "Its bundle id", label: "Its launchd label" }[way]}<input value={where} required placeholder={WAYS[way].example} spellCheck={false} autoCapitalize="off" onChange={(event) => setWhere(event.target.value)} /></label>
      </div>
      <Problem text={error} />
      <div className="buttons">
        <button className="ink" disabled={busy || !name.trim() || !where.trim()}>{busy ? "Protecting…" : "Protect it"}</button>
        <button type="button" className="quiet" onClick={() => setOpen(false)}>Never mind</button>
      </div>
    </form>
  );
}

function Stopped({ one }: { one: Refusal }) {
  const [sure, setSure] = useState(false);
  const act = useAct();
  return (
    <div className="labels-question">
      <p><b>{one.what}</b> · <span className="help"><Ago at={one.at} />. Refused: {one.why.replace(/\.$/, "")}.</span></p>
      <Became act={act} done="Done, just this once." />
      {one.request && !act.order && (sure ? (
        <div className="buttons">
          <span>Just this once, only from here. It's written in the logbook.</span>
          <button type="button" className="ink danger" disabled={act.busy} onClick={() => act.act([one.request!], { override: true })}>{act.busy ? "One moment…" : "Override once"}</button>
          <button type="button" className="quiet" onClick={() => setSure(false)}>Never mind</button>
        </div>
      ) : <button type="button" className="quiet" onClick={() => setSure(true)}>Override once…</button>)}
    </div>
  );
}
