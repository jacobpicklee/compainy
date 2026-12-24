// What's on paper: the printout, the work orders on the clipboard, the runbook and the logbook.
import { useState } from "react";
import { Near } from "../../near/near.tsx";
import { BACK, note, Password, type Close } from "./panels-shared.tsx";
import { bytes, update, useBasement, type Happening, type WorkOrder } from "./sample.ts";

// ---- The printer -----------------------------------------------------------

const WHO: Record<Happening["who"], string> = { tech: "The tech", you: "You", discord: "Discord", basement: "The basement" };
const KIND: Record<Happening["kind"], string> = { tool: "looked", said: "said", order: "work order", done: "done", refused: "refused" };

export function Printer({ close }: Close) {
  const { happenings, tech } = useBasement();
  const [who, setWho] = useState<Happening["who"] | "all">("all");
  const shown = happenings.filter((happening) => who === "all" || happening.who === who);
  return (
    <Near
      kind="tractor" label="The printout" close={close} back={BACK}
      head={
        <>
          <h2>The printout</h2>
          <p className="help">Every step {tech.name} and the basement took, as it happened. Newest at the bottom, like real paper.</p>
          <div className="filter" role="group" aria-label="Whose steps">
            {(["all", "tech", "you", "discord", "basement"] as const).map((one) => (
              <button key={one} type="button" aria-pressed={who === one} onClick={() => setWho(one)}>{one === "all" ? "Everyone" : WHO[one]}</button>
            ))}
          </div>
        </>
      }
    >
      <ol className="printout">
        {shown.length === 0 && <li className="help">Nothing printed yet.</li>}
        {shown.map((happening) => (
          <li key={happening.id} data-kind={happening.kind}>
            <time>{happening.at}</time>
            <span className="printed-who">{WHO[happening.who]} · {KIND[happening.kind]}</span>
            <span className="printed-what">{happening.kind === "tool" ? <code>{happening.text}</code> : happening.text}</span>
            {happening.result && <span className="printed-result">→ {happening.result}</span>}
          </li>
        ))}
      </ol>
    </Near>
  );
}

// ---- Work orders -----------------------------------------------------------

const TIER: Record<WorkOrder["tier"], string> = { T0: "Only looks", T1: "Safe, can be undone", T2: "Needs care", T3: "Never allowed" };

export function Orders({ close }: Close) {
  const { orders, tech } = useBasement();
  return (
    <Near
      kind="sheet clipboard orders" label="Work orders" close={close} back={BACK}
      head={
        <>
          <h2>Work orders</h2>
          <p className="help">{orders.length === 0 ? "Nothing waits for you." : `${tech.name} needs your yes for ${orders.length === 1 ? "this" : `these ${orders.length}`}. Nothing happens until you answer, and they expire by themselves.`}</p>
        </>
      }
    >
      {orders.length === 0 ? <p className="all-done">All done. {tech.name} goes back to watching the racks.</p> : orders.map((order) => <Order key={order.id} order={order} />)}
    </Near>
  );
}

function Order({ order }: { order: WorkOrder }) {
  const [picked, setPicked] = useState(() => new Set(order.items.map(({ id }) => id)));
  const [password, setPassword] = useState("");
  const [always, setAlways] = useState(false);
  const frees = order.items.filter(({ id }) => picked.has(id)).reduce((sum, { frees = 0 }) => sum + frees, 0);
  const ready = picked.size > 0 && (!order.admin || password.length > 0);

  const finish = (decision: "approved" | "denied", rule: boolean) => {
    update((now) => ({
      orders: now.orders.filter(({ id }) => id !== order.id),
      rules: rule ? [...now.rules, { id: `rule-${Date.now()}`, text: `Always: ${order.title}`, scope: "exactly this, from a work order", until: "in 7 days", on: true }] : now.rules,
      paused: now.paused,
    }));
    const done = order.items.filter(({ id }) => picked.has(id)).map(({ text }) => text).join(", ");
    note(
      { who: "you", kind: decision === "approved" ? "done" : "refused", text: `${decision === "approved" ? "Approved" : "Denied"}: ${order.title}`, result: decision === "approved" ? (frees ? `${bytes(frees)} freed` : "Done") : "Nothing was done" },
      { tool: order.admin ? "privileged" : "approval", tier: order.tier, what: decision === "approved" ? done : order.title, decision, by: "you in the basement", result: decision === "approved" ? "Done" : "Nothing done", undo: decision === "approved" ? order.undo : undefined },
    );
  };

  return (
    <article className="order" aria-label={order.title}>
      <header className="order-head">
        <h3>{order.title}</h3>
        <span className="tier" data-tier={order.tier}>{TIER[order.tier]}</span>
      </header>
      <p>{order.why}</p>
      <ul className="order-items">
        {order.items.map((item) => (
          <li key={item.id}>
            <label className="check">
              <input
                type="checkbox" checked={picked.has(item.id)}
                onChange={() => setPicked((now) => {
                  const next = new Set(now);
                  if (!next.delete(item.id)) next.add(item.id);
                  return next;
                })}
              />
              <span><b>{item.text}</b><span className="help"> · {item.detail}</span></span>
            </label>
          </li>
        ))}
      </ul>
      <dl className="order-facts">
        {frees > 0 && <div><dt>Frees</dt><dd>about {bytes(frees)}</dd></div>}
        <div><dt>Undo</dt><dd>{order.undo}</dd></div>
        <div><dt>Expires</dt><dd>in {order.expires} min</dd></div>
      </dl>
      {order.localOnly && <p className="here-only">Only here: Discord can't answer this one.</p>}
      {order.admin && <Password id={`password-${order.id}`} value={password} onChange={setPassword} />}
      {always && !order.admin && (
        <p className="always">A rule will allow exactly this for 7 days, and you'll find it in the runbook. <button type="button" className="quiet" onClick={() => finish("approved", true)}>Make the rule and approve</button> <button type="button" className="quiet" onClick={() => setAlways(false)}>Never mind</button></p>
      )}
      <div className="stamps">
        <button type="button" className="stamp" disabled={!ready} onClick={() => finish("approved", false)}>Approve{picked.size < order.items.length && picked.size > 0 ? ` ${picked.size}` : ""}</button>
        <button type="button" className="stamp no" onClick={() => finish("denied", false)}>Deny</button>
        {!order.admin && !always && <button type="button" className="quiet" onClick={() => setAlways(true)}>Always allow…</button>}
      </div>
    </article>
  );
}

// ---- The runbook -----------------------------------------------------------

export function Runbook({ close }: Close) {
  const { rules, tech } = useBasement();
  const proposed = rules.filter(({ proposed }) => proposed);
  const standing = rules.filter(({ proposed }) => !proposed);
  const set = (id: string, change: (rule: (typeof rules)[number]) => Partial<(typeof rules)[number]> | null) =>
    update((now) => ({ rules: now.rules.flatMap((rule) => (rule.id !== id ? [rule] : change(rule) === null ? [] : [{ ...rule, ...change(rule) }])) }));
  return (
    <Near
      kind="binder" label="The runbook" close={close} back={BACK}
      head={<><h2>The runbook</h2><p className="help">What {tech.name} may do without asking you each time. Only you can add a rule; he can only suggest one.</p></>}
    >
      <div className="pages">
        {proposed.length > 0 && (
          <section className="fields">
            <h3>Suggested by {tech.name}</h3>
            {proposed.map((rule) => (
              <div key={rule.id} className="rule proposed">
                <p><b>{rule.text}</b></p>
                <p className="help">{rule.scope}{rule.until ? ` · until ${rule.until}` : " · no end date"}</p>
                <div className="buttons">
                  <button type="button" className="ink" onClick={() => { set(rule.id, () => ({ proposed: false, on: true })); note({ who: "you", kind: "done", text: `Accepted a rule: ${rule.text}` }, { tool: "rules", tier: "T0", what: rule.text, decision: "approved", by: "you in the basement", result: "Rule on" }); }}>Accept</button>
                  <button type="button" className="plain" onClick={() => { set(rule.id, () => null); note({ who: "you", kind: "refused", text: `Rejected a rule: ${rule.text}` }); }}>Reject</button>
                </div>
              </div>
            ))}
          </section>
        )}
        <section className="fields">
          <h3>Rules</h3>
          {standing.length === 0 && <p className="help">None yet. Answer a work order with "Always allow…" to add one.</p>}
          {standing.map((rule) => (
            <label key={rule.id} className="rule check">
              <input type="checkbox" checked={rule.on} onChange={() => set(rule.id, (now) => ({ on: !now.on }))} />
              <span><b>{rule.text}</b><span className="help"> · {rule.scope}{rule.until ? ` · until ${rule.until}` : ""}</span></span>
            </label>
          ))}
          <p className="help">Some things never follow a rule: anything that needs your password, deleting more than 20 GB in a day, and quitting an app that may hold unsaved work for the first time.</p>
        </section>
      </div>
    </Near>
  );
}

// ---- The logbook -----------------------------------------------------------

/** How a step was decided, said with who asked or decided. */
const DECISION: Record<string, (by: string) => string> = {
  allowed: (by) => `allowed by ${by}`, approved: (by) => `approved by ${by}`, denied: (by) => `denied by ${by}`,
  refused: (by) => `asked by ${by}, refused`, read: (by) => `only looked, by ${by}`, undone: (by) => `undone by ${by}`,
};

export function Logbook({ close }: Close) {
  const { audit } = useBasement();
  const [query, setQuery] = useState("");
  const words = query.trim().toLowerCase();
  const shown = audit.filter((row) => !words || `${row.tool} ${row.what} ${row.by} ${row.result}`.toLowerCase().includes(words));
  return (
    <Near
      kind="logbook" label="The logbook" close={close} back={BACK}
      head={
        <>
          <h2>The logbook</h2>
          <p className="help">Every step, also the ones that only looked. Nothing is ever crossed out.</p>
          <label className="search">Find<input type="search" value={query} placeholder="Spotify, storage, Discord…" onChange={(event) => setQuery(event.target.value)} /></label>
        </>
      }
    >
      <ol className="log">
        {shown.length === 0 && <li className="help">Nothing like that in the logbook.</li>}
        {shown.map((row) => (
          <li key={row.id} data-decision={row.decision}>
            <time>{row.at}</time>
            <div>
              <p><b>{row.what}</b> <span className="help">· {row.tool} · {(DECISION[row.decision] ?? DECISION.approved!)(row.by)}</span></p>
              <p className="help">{row.result}{row.undo ? ` · ${row.undo}` : ""}</p>
            </div>
            {row.undo && !row.undo.startsWith("Can't") && (
              <button
                type="button" className="plain"
                onClick={() => {
                  update((now) => ({ audit: now.audit.map((one) => (one.id === row.id ? { ...one, undo: undefined, result: `${one.result} · undone` } : one)) }));
                  note({ who: "you", kind: "done", text: `Undid: ${row.what}`, result: row.undo }, { tool: "undo", tier: row.tier, what: row.what, decision: "approved", by: "you in the basement", result: "Undone" });
                }}
              >Undo</button>
            )}
          </li>
        ))}
      </ol>
    </Near>
  );
}
