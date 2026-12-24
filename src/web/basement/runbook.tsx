// The runbook: what the tech may do without asking. And his notebook, in the same binder: what
// he knows about this Mac and what the owner wants.
import { useState } from "react";
import type { NoteEntry, Rule } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { ruleText } from "../lib/basement-text.ts";
import { Near } from "../near/near.tsx";
import { Ago, formatWhen, Problem, sendOnEnter, useAction, useDraft } from "../ui.tsx";
import { BACK, useBasement, type Close } from "./shared.tsx";

export function Runbook({ close }: Close) {
  const { state: { rules, tech, notebook } } = useBasement();
  const proposed = rules.filter(({ proposed }) => proposed);
  const standing = rules.filter(({ proposed }) => !proposed);
  // What still has to be looked at first, and then the newest.
  const notes = [...notebook].sort((a, b) => Number(a.reviewed) - Number(b.reviewed) || b.at - a.at);
  return (
    <Near
      kind="binder" label="The runbook" close={close} back={BACK}
      head={<><h2>The runbook</h2><p className="help">What {tech.name} may do without asking you each time. Only you can add a rule; he can only suggest one.</p></>}
    >
      <div className="pages">
        {proposed.length > 0 && (
          <section className="fields">
            <h3>Suggested by {tech.name}</h3>
            {proposed.map((rule) => <Proposed key={rule.id} rule={rule} />)}
          </section>
        )}
        <section className="fields">
          <h3>Rules</h3>
          {standing.length === 0 && <p className="help">None yet. Answer a work order with "Always allow…" to add one.</p>}
          {standing.map((rule) => <Standing key={rule.id} rule={rule} />)}
          <p className="help">Some things never follow a rule: anything that needs your password, deleting more than 20 GB in a day, and quitting an app that may hold unsaved work for the first time.</p>
        </section>
        <section className="fields">
          <h3>{tech.name}'s notebook</h3>
          <p className="help">What he keeps in mind about this Mac and about what you want. It tells him things; it never allows anything.</p>
          {notes.length === 0 && <p className="help">Nothing in it yet.</p>}
          {notes.map((entry) => <Note key={entry.id} entry={entry} />)}
          <NewNote />
        </section>
      </div>
    </Near>
  );
}

function useRule(rule: Rule) {
  const { live } = useBasement();
  const { busy, error, run } = useAction();
  return {
    busy, error,
    set: (body: { on?: boolean; accept?: true }) =>
      run(async () => {
        await api.setRule(rule.id, body);
        live.put({ type: "basement.rule", rule: { ...rule, ...(body.accept ? { proposed: false, on: true } : { on: body.on ?? rule.on }) } });
      }),
    remove: () =>
      run(async () => {
        await api.removeRule(rule.id);
        live.put({ type: "basement.ruleRemoved", ruleId: rule.id });
      }),
  };
}

function Proposed({ rule }: { rule: Rule }) {
  const { busy, error, set, remove } = useRule(rule);
  return (
    <div className="rule proposed">
      <p><b>{rule.text}</b></p>
      <p className="help">{ruleText(rule, formatWhen)}{rule.until === null && " · no end date"}</p>
      <Problem text={error} />
      <div className="buttons">
        <button type="button" className="ink" disabled={busy} onClick={() => set({ accept: true })}>Accept</button>
        <button type="button" className="plain" disabled={busy} onClick={remove}>Reject</button>
      </div>
    </div>
  );
}

function Standing({ rule }: { rule: Rule }) {
  const [sure, setSure] = useState(false);
  const { busy, error, set, remove } = useRule(rule);
  return (
    <div className="rule">
      <div className="rule-row">
        <label className="check">
          <input type="checkbox" checked={rule.on} disabled={busy} onChange={() => set({ on: !rule.on })} />
          <span><b>{rule.text}</b><span className="help"> · {ruleText(rule, formatWhen)}</span></span>
        </label>
        {!sure && <button type="button" className="quiet" aria-label={`Remove the rule: ${rule.text}`} onClick={() => setSure(true)}>Remove…</button>}
      </div>
      {sure && <Sure busy={busy} yes={remove} no={() => setSure(false)} />}
      <Problem text={error} />
    </div>
  );
}

const Sure = ({ busy, yes, no }: { busy: boolean; yes(): void; no(): void }) => (
  <div className="buttons">
    <button type="button" className="ink danger" disabled={busy} onClick={yes}>Remove it</button>
    <button type="button" className="quiet" onClick={no}>Keep it</button>
  </div>
);

// ---- The notebook ----------------------------------------------------------

function Note({ entry }: { entry: NoteEntry }) {
  const { state: { tech }, live } = useBasement();
  const [text, setText] = useState<string | null>(null);
  const [sure, setSure] = useState(false);
  const { busy, error, run } = useAction();
  const set = (body: { text?: string; reviewed?: true }) =>
    run(async () => {
      await api.setNote(entry.id, body);
      live.put({ type: "basement.note", entry: { ...entry, ...body } });
      setText(null);
    });
  const remove = () =>
    run(async () => {
      await api.removeNote(entry.id);
      live.put({ type: "basement.noteRemoved", entryId: entry.id });
    });
  return (
    <div className={entry.reviewed ? "rule" : "rule proposed"}>
      {text === null ? <p className="note-text">{entry.text}</p> : (
        <form className="fields" id={`note-${entry.id}`} onSubmit={(event) => { event.preventDefault(); void set({ text: text.trim(), ...(!entry.reviewed && { reviewed: true }) }); }}>
          <textarea aria-label="The note" rows={2} value={text} required autoFocus onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
        </form>
      )}
      <p className="help">{entry.by === "you" ? "Written by you" : `Written by ${tech.name}`}, <Ago at={entry.at} />{!entry.reviewed && ". You haven't looked at this yet"}</p>
      <Problem text={error} />
      {sure ? <Sure busy={busy} yes={remove} no={() => setSure(false)} /> : text !== null ? (
        <div className="buttons">
          <button className="ink" form={`note-${entry.id}`} disabled={busy || !text.trim()}>Save</button>
          <button type="button" className="quiet" onClick={() => setText(null)}>Never mind</button>
        </div>
      ) : (
        <div className="buttons">
          {!entry.reviewed && <button type="button" className="ink" disabled={busy} onClick={() => set({ reviewed: true })}>That's right</button>}
          <button type="button" className="quiet" onClick={() => setText(entry.text)}>Change it</button>
          <button type="button" className="quiet" onClick={() => setSure(true)}>Remove…</button>
        </div>
      )}
    </div>
  );
}

function NewNote() {
  const { state: { tech } } = useBasement();
  const [text, setText] = useDraft("basement.note");
  const { busy, error, run } = useAction();
  return (
    <form className="fields" onSubmit={(event) => { event.preventDefault(); void run(async () => { await api.addNote(text.trim()); setText(""); }); }}>
      <label>Something {tech.name} should know<textarea rows={2} value={text} placeholder="I use Blender on weekends only" onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} /></label>
      <Problem text={error} />
      <div className="buttons"><button className="ink" disabled={busy || !text.trim()}>{busy ? "Writing…" : "Write it down"}</button></div>
    </form>
  );
}
