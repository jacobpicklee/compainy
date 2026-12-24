// Work orders, on the clipboard that the tech holds out at the help desk.
import { useState } from "react";
import type { WorkOrder } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { pendingOrders } from "../lib/basement.ts";
import { left, memory, ORDER_STATES, TIERS, VIA } from "../lib/basement-text.ts";
import { count, size } from "../lib/text.ts";
import { Near } from "../near/near.tsx";
import { Ago, Problem, useAction, useNow } from "../ui.tsx";
import { BACK, Password, useBasement, usePassword, type Close } from "./shared.tsx";

export function Orders({ close }: Close) {
  const { state } = useBasement();
  const { tech } = state;
  const waiting = pendingOrders(state);
  const answered = state.orders.filter((order) => order.state !== "pending").sort((a, b) => b.at - a.at).slice(0, 8);
  return (
    <Near
      kind="sheet clipboard orders" label="Work orders" close={close} back={BACK}
      head={
        <>
          <h2>Work orders</h2>
          <p className="help">{waiting.length === 0 ? "Nothing waits for you." : `${tech.name} needs your yes for ${waiting.length === 1 ? "this" : `these ${waiting.length}`}. Nothing happens until you answer, and they expire by themselves.`}</p>
        </>
      }
    >
      {waiting.length === 0 && <p className="all-done">All done. {tech.name} goes back to watching the racks.</p>}
      {waiting.map((order) => <Order key={order.id} order={order} />)}
      {answered.length > 0 && (
        <section className="order answered" aria-labelledby="answered">
          <h3 id="answered">Answered</h3>
          <ul className="lines">
            {answered.map((order) => (
              <li key={order.id}>
                <b>{order.title}</b> <span className="help">· {ORDER_STATES[order.state]}.{order.answeredBy && ` Answered by ${VIA[order.answeredBy]}.`} Asked <Ago at={order.at} /></span>
                {[...new Set(order.items.flatMap(({ result }) => result ?? []))].map((result) => <span key={result} className="help"> → {result}</span>)}
              </li>
            ))}
          </ul>
        </section>
      )}
    </Near>
  );
}

/** Whether this browser is on the Mac itself, which some orders ask for. */
const ON_THIS_MAC = location.hostname === "127.0.0.1" || location.hostname === "localhost";

function Order({ order }: { order: WorkOrder }) {
  const { state, live } = useBasement();
  const now = useNow();
  /** What the owner left out, so that anything new in it is in sight and ticked, like the rest. */
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [always, setAlways] = useState(false);
  const password = usePassword();
  const { busy, error, run } = useAction();
  const picked = order.items.filter(({ id }) => !skipped.has(id));
  const frees = picked.reduce((sum, { frees }) => sum + (frees ?? 0), 0);
  // Quitting frees memory, which is counted differently from the disk.
  const quits = order.items.every(({ action }) => /^(app|process|kill)_/.test(action));
  const elsewhere = order.localOnly && state.settings.localOnlyLoopback && !ON_THIS_MAC;
  const late = order.expiresAt <= now;
  const ready = picked.length > 0 && !busy && !late && !elsewhere && (!order.admin || password.typed);
  const items = picked.length < order.items.length ? picked.map(({ id }) => id) : undefined;
  const answer = (work: () => Promise<WorkOrder>) => run(async () => live.put({ type: "basement.order", order: await work() }));
  const approve = (rule: boolean) =>
    answer(() => (order.admin ? api.approveAsAdmin(order.id, password.take(), order.rev, items) : api.answer(order.id, { answer: "approve", items, always: rule || undefined, rev: order.rev })));
  return (
    <article className="order" aria-label={order.title}>
      <header className="order-head">
        <h3>{order.title}</h3>
        <span className="tier" data-tier={order.tier}>{TIERS[order.tier]}</span>
      </header>
      {order.why && <p>{order.why}</p>}
      <ul className="order-items">
        {order.items.map((item) => (
          <li key={item.id}>
            <label className="check">
              <input
                type="checkbox" checked={!skipped.has(item.id)} disabled={busy}
                onChange={() => {
                  const next = new Set(skipped);
                  if (!next.delete(item.id)) next.add(item.id);
                  setSkipped(next);
                }}
              />
              <span><b>{item.text}</b><span className="help"> · {item.detail}</span></span>
            </label>
          </li>
        ))}
      </ul>
      <dl className="order-facts">
        {frees > 0 && <div><dt>Frees</dt><dd>about {(quits ? memory : size)(frees)}</dd></div>}
        <div><dt>Undo</dt><dd>{order.undo}</dd></div>
        <div><dt>Expires</dt><dd>{left(order.expiresAt, now)}</dd></div>
        <div><dt>Asked by</dt><dd>{VIA[order.proposedBy]}</dd></div>
      </dl>
      {order.localOnly && <p className="here-only">{elsewhere ? "Only at the Mac itself: open compAIny there to approve this." : "Only here: Discord can't answer this one."}</p>}
      {order.admin && !elsewhere && <Password password={password} />}
      {always && (
        <p className="always">
          A rule will allow exactly this from now on, and you'll find it in the runbook.{" "}
          <button type="button" className="quiet" disabled={!ready} onClick={() => approve(true)}>Make the rule and approve</button>{" "}
          <button type="button" className="quiet" onClick={() => setAlways(false)}>Never mind</button>
        </p>
      )}
      <Problem text={error} />
      <div className="stamps">
        <button type="button" className="stamp" disabled={!ready} onClick={() => approve(false)}>Approve{items && items.length > 0 ? ` ${items.length}` : ""}</button>
        <button type="button" className="stamp no" disabled={busy} onClick={() => answer(() => api.answer(order.id, { answer: "deny", rev: order.rev }))}>Deny</button>
        {!order.admin && !order.localOnly && !always && <button type="button" className="quiet" disabled={!ready} onClick={() => setAlways(true)}>Always allow…</button>}
        <span role="status" className="help">{busy ? "One moment…" : late ? "This one is about to expire." : items && `${count(order.items.length - items.length, "item")} left out`}</span>
      </div>
    </article>
  );
}
