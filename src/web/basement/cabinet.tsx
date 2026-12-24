// What's in this Mac: the parts cabinet, the padlocks and the patch panel.
import { useState } from "react";
import { basement as api } from "../lib/api.ts";
import { reachable } from "../lib/basement-text.ts";
import { Near } from "../near/near.tsx";
import { Ago, Problem, useAction, useNow } from "../ui.tsx";
import { BACK, useBasement, type Close } from "./shared.tsx";

export function Cabinet({ close }: Close) {
  const { state: { drawers } } = useBasement();
  const [open, setOpen] = useState(drawers[0]?.id);
  const drawer = drawers.find(({ id }) => id === open) ?? drawers[0];
  const looking = useAction();
  const now = useNow();
  const fresh = drawer !== undefined && now - drawer.checkedAt < 60_000;
  return (
    <Near
      kind="cabinet" label="The parts cabinet" close={close} back={BACK}
      head={
        <>
          <h2>The parts cabinet</h2>
          <div className="drawers" role="tablist" aria-label="Drawers">
            {drawers.map(({ id, name }) => <button key={id} type="button" role="tab" aria-selected={id === drawer?.id} onClick={() => setOpen(id)}><i aria-hidden="true" />{name}</button>)}
          </div>
        </>
      }
      foot={
        <>
          <Problem text={looking.error} />
          <div className="buttons">
            <button type="button" className="plain" disabled={looking.busy || fresh} onClick={() => looking.run(async () => void (await api.rescan(["drawers"])))}>{looking.busy ? "Looking…" : fresh ? "Looked just now" : "Look again"}</button>
            <span className="help">{drawer && !fresh && <>Looked <Ago at={drawer.checkedAt} />. </>}Once a minute at most, so the Mac stays quiet.</span>
          </div>
        </>
      }
    >
      {!drawer ? <p>The drawers are still being filled. Look again in a minute.</p> : (
        <dl className="parts" role="tabpanel" aria-label={drawer.name}>
          {drawer.unavailable && <p className="help">{drawer.unavailable}</p>}
          {!drawer.unavailable && drawer.rows.length === 0 && <p className="help">Nothing in this one.</p>}
          {drawer.rows.map((row, i) => (
            // Two things can have the same name.
            <div key={i} data-bad={row.bad || undefined}>
              <dt>{row.name}</dt>
              <dd>{row.value}{row.note && <span className="help"> · {row.note}</span>}</dd>
            </div>
          ))}
        </dl>
      )}
    </Near>
  );
}

// ---- The padlocks ----------------------------------------------------------

export function Locks({ close }: Close) {
  const { state: { locks, tech } } = useBasement();
  const open = locks.filter(({ locked }) => locked === false).length;
  return (
    <Near
      kind="pegboard" label="The padlocks" close={close} back={BACK}
      head={<><h2>The padlocks</h2><p className="help">{locks.length === 0 ? "Nobody has looked at them yet." : open === 0 ? "None of them is open." : `${open} of ${locks.length} ${open === 1 ? "is" : "are"} open.`}</p></>}
    >
      <ul className="padlocks">
        {locks.map((lock) => (
          <li key={lock.id} data-open={lock.locked === false || undefined} data-unknown={lock.locked === null || undefined}>
            <i className="padlock" aria-hidden="true" />
            <div>
              <p><b>{lock.name}</b> · {lock.locked === null ? "couldn't be read" : lock.locked ? "locked" : "open"}</p>
              <p className="help">{lock.what}</p>
            </div>
          </li>
        ))}
      </ul>
      <p className="never">{tech.name} never changes these, and nobody can ask him to. They're yours to change in System Settings.</p>
    </Near>
  );
}

// ---- The patch panel -------------------------------------------------------

export function Patch({ close }: Close) {
  const { state: { ports } } = useBasement();
  const open = new Set(ports.filter((port) => port.open).map(({ port }) => port)).size;
  return (
    <Near
      kind="patchpanel" label="The patch panel" close={close} back={BACK}
      head={<><h2>The patch panel</h2><p className="help">Programs waiting for connections. {open ? `${open} can be reached from your network; the rest only from this Mac or through Tailscale.` : "None can be reached from your network."}</p></>}
    >
      {ports.length === 0 && <p className="empty">Nothing is plugged in.</p>}
      <ul className="sockets">
        {ports.map((port) => (
          <li key={`${port.port} ${port.address} ${port.pid}`} data-open={port.open || undefined}>
            <span className="socket" aria-hidden="true"><i /></span>
            <b className="port">{port.port}</b>
            <span>{port.program}<span className="help"> · {reachable(port)}</span></span>
            {port.protected && <span className="tag small" title={port.protected.reason}>Protected<span className="sr-only">: {port.protected.reason}</span></span>}
          </li>
        ))}
      </ul>
    </Near>
  );
}
