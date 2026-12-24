// The junk corner: space that can be freed. And the cage next to it: what was put away, and comes back.
import { useState } from "react";
import type { Reclaimable, Stowed, WorkOrder } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { clean, putBack } from "../lib/basement-actions.ts";
import { pendingOrders } from "../lib/basement.ts";
import { percent } from "../lib/basement-text.ts";
import { Link, navigate, urls } from "../lib/router.tsx";
import { count, size } from "../lib/text.ts";
import { Near } from "../near/near.tsx";
import { Ago, Problem, useAction } from "../ui.tsx";
import { BACK, Became, Password, useAct, useBasement, usePassword, type Close } from "./shared.tsx";

const SIDES = { junk: "Junk", cage: "Cage" } as const;
const NAMES = { junk: "The junk corner", cage: "The cage" };

export function Junk({ side, close }: Close & { side: keyof typeof SIDES }) {
  const { state } = useBasement();
  /** Kinds that go as a whole, and the items of the others. */
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [previewing, setPreviewing] = useState(false);
  const [swept, setSwept] = useState<WorkOrder | null>(null);
  const act = useAct();
  const toggle = (id: string) => {
    const next = new Set(picked);
    if (!next.delete(id)) next.add(id);
    setPicked(next);
  };
  const chosen = state.reclaimable.filter((kind) => !kind.reportOnly && (kind.pick ? kind.choices.some(({ id }) => picked.has(id)) : picked.has(kind.id)));
  const total = chosen.reduce((sum, kind) => sum + sizeOf(kind, picked), 0);
  const sweep = () =>
    act.act(clean(chosen, picked), {
      done: (order) => {
        setSwept(order);
        setPicked(new Set());
        setPreviewing(false);
      },
    });
  const preview = previewing && chosen.length > 0;
  return (
    <Near
      kind="junk" label={NAMES[side]} close={close} back={BACK}
      head={
        <>
          <h2>{NAMES[side]}</h2>
          <div className="tabs" role="tablist">
            {(["junk", "cage"] as const).map((one) => (
              <button key={one} type="button" role="tab" aria-selected={side === one} onClick={() => navigate(urls.basement(one), { replace: true })}>{SIDES[one]}</button>
            ))}
          </div>
        </>
      }
      foot={side === "junk" && !swept ? (
        <>
          <Became act={act} />
          <div className="buttons">
            {preview ? (
              <>
                <button type="button" className="ink" disabled={act.busy} onClick={sweep}>{act.busy ? "Sweeping…" : "Sweep it up"}</button>
                <button type="button" className="quiet" disabled={act.busy} onClick={() => setPreviewing(false)}>Back to picking</button>
              </>
            ) : (
              <button type="button" className="ink" disabled={chosen.length === 0} onClick={() => { act.forget(); setPreviewing(true); }}>See what goes{total ? ` (${size(total)})` : ""}</button>
            )}
          </div>
        </>
      ) : undefined}
    >
      {side === "cage" ? <Cage />
        : swept ? <Swept order={swept} again={() => { act.forget(); setSwept(null); }} />
        : preview ? <Preview kinds={chosen} picked={picked} />
        : <Pick picked={picked} toggle={toggle} />}
    </Near>
  );
}

const sizeOf = ({ pick, choices, bytes }: Reclaimable, picked: ReadonlySet<string>) =>
  pick ? choices.reduce((sum, item) => sum + (picked.has(item.id) ? item.bytes : 0), 0) : bytes;

function Pick({ picked, toggle }: { picked: ReadonlySet<string>; toggle(id: string): void }) {
  const { state: { volumes, metrics: { disk }, reclaimable } } = useBasement();
  const used = disk.total ? (disk.total - disk.free) / disk.total : 0;
  const counted = Math.min(...reclaimable.map(({ scannedAt }) => scannedAt));
  const looking = useAction();
  return (
    <div className="fields">
      <div className="volume">
        <p className="row-between"><span>{volumes[0]?.name ?? "The Mac's disk"}</span><b>{size(disk.free)} free of {size(disk.total)}</b></p>
        <div className="meter" role="img" aria-label={`${percent(used)} full`}><i style={{ width: `${used * 100}%` }} /></div>
      </div>
      <h3>What could go</h3>
      {reclaimable.length === 0 && <p className="help">Nothing left in the corner.</p>}
      <ul className="boxes">
        {reclaimable.map((kind) => {
          const what = <><b>{kind.name}</b> <span className="size">{size(kind.bytes)}</span></>;
          return (
            <li key={kind.id} data-stays={kind.reportOnly ? true : undefined}>
              {kind.reportOnly || kind.pick ? <p>{what}</p> : (
                <label className="check"><input type="checkbox" checked={picked.has(kind.id)} onChange={() => toggle(kind.id)} /><span>{what}</span></label>
              )}
              <p className="help">{kind.reportOnly ?? kind.how}</p>
              {kind.pick && !kind.reportOnly ? (
                <details className="choices">
                  <summary>Pick from {count(kind.choices.length, "item")}{sizeOf(kind, picked) > 0 && `, ${size(sizeOf(kind, picked))} picked`}</summary>
                  <ul>
                    {kind.choices.map((item) => (
                      <li key={item.id}>
                        <label className="check">
                          <input type="checkbox" checked={picked.has(item.id)} onChange={() => toggle(item.id)} />
                          <span><span className="path">{item.path}</span> <span className="help">{size(item.bytes)}{item.lastUsed !== null && <>, last used <Ago at={item.lastUsed} /></>}</span></span>
                        </label>
                      </li>
                    ))}
                  </ul>
                </details>
              ) : kind.sample[0] && <p className="path">{kind.sample[0]}</p>}
            </li>
          );
        })}
      </ul>
      <Problem text={looking.error} />
      <p className="help">
        {reclaimable.length > 0 && <>Counted <Ago at={counted} />. </>}
        <button type="button" className="quiet" disabled={looking.busy} onClick={() => looking.run(async () => void (await api.rescan(["reclaimable", "volumes"])))}>{looking.busy ? "Counting…" : "Count again"}</button>
      </p>
    </div>
  );
}

function Preview({ kinds, picked }: { kinds: Reclaimable[]; picked: ReadonlySet<string> }) {
  return (
    <div className="fields">
      <h3>This is what goes</h3>
      <ul className="boxes">
        {kinds.map((kind) => {
          const paths = kind.pick ? kind.choices.filter(({ id }) => picked.has(id)).map(({ path }) => path) : kind.sample;
          const items = kind.pick ? paths.length : kind.items;
          return (
            <li key={kind.id}>
              <p><b>{kind.name}</b> · {size(sizeOf(kind, picked))}, {count(items, "item")}</p>
              <p className="help">{kind.how}</p>
              {paths.map((path) => <p key={path} className="path">{path}</p>)}
              {items > paths.length && <p className="help">and {count(items - paths.length, "more", "more")}</p>}
            </li>
          );
        })}
      </ul>
      <p className="help">Nothing inside your projects is ever swept: their build leftovers are each company's Janitor's.</p>
    </div>
  );
}

function Swept({ order, again }: { order: WorkOrder; again(): void }) {
  const [only] = order.items;
  return (
    <div className="swept" role="status">
      <p className="big">{order.items.length === 1 ? (only!.result ?? "Swept.") : "Swept."}</p>
      {order.items.length > 1 && <ul className="lines">{order.items.map((item) => <li key={item.id}><b>{item.text}</b>{item.result && <span className="help"> → {item.result}</span>}</li>)}</ul>}
      <p>What went to the Trash can be put back from <Link to={urls.basement("logbook")}>the logbook</Link>.</p>
      <button type="button" className="plain" onClick={again}>Look again</button>
    </div>
  );
}

// ---- The cage --------------------------------------------------------------

function Cage() {
  const { state } = useBasement();
  const { cage } = state;
  const coming = pendingOrders(state).filter(({ items }) => items.some(({ action }) => action === "daemon_remove" || action === "leftovers_quarantine"));
  const act = useAct();
  return (
    <div className="fields">
      <p>What was put away instead of deleted, so it can come back. Things from outside your home folder are in a cage only root can open.</p>
      <Became act={act} done="It's back where it was." />
      {cage.length + coming.length === 0 && <p className="help">The cage is empty.</p>}
      <ul className="boxes">
        {coming.map((order) => (
          <li key={order.id}>
            <p><b>{order.title}</b></p>
            <p className="help">Waiting for your yes on a work order.</p>
            <Link className="quiet" to={urls.basement("orders")}>See the work order</Link>
          </li>
        ))}
        {cage.map((item) => <Caged key={item.id} item={item} act={act} />)}
      </ul>
    </div>
  );
}

function Caged({ item, act }: { item: Stowed; act: ReturnType<typeof useAct> }) {
  const password = usePassword();
  return (
    <li>
      <p><b>{item.name}</b> · {size(item.bytes)}</p>
      <p className="path">{item.from}</p>
      <p className="help">Put away <Ago at={item.at} />.</p>
      <div className="fields">
        {item.root && <Password password={password} />}
        <div className="buttons">
          <button type="button" className="plain" disabled={act.busy || (item.root && !password.typed)} onClick={() => act.act([putBack(item)], { password: item.root ? password.take : undefined })}>{act.busy ? "One moment…" : "Put back"}</button>
        </div>
      </div>
    </li>
  );
}
