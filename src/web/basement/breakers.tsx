// The breaker box: what starts by itself with the Mac.
import { useState } from "react";
import type { StartupItem } from "../../shared/basement.ts";
import { flip } from "../lib/basement-actions.ts";
import { inBreakerOrder, startsAs } from "../lib/basement-text.ts";
import { Near } from "../near/near.tsx";
import { BACK, Became, Password, useAct, useBasement, usePassword, type Close } from "./shared.tsx";

export function Breakers({ close }: Close) {
  const { state } = useBasement();
  const [asking, setAsking] = useState<string | null>(null);
  const act = useAct();
  return (
    <Near
      kind="breakers" label="The breaker box" close={close} back={BACK}
      head={<><h2>The breaker box</h2><p className="help">What starts by itself with the Mac. Turning one off is kept for 90 days, so it can be turned on again.</p></>}
      foot={act.error || act.order ? <Became act={act} /> : undefined}
    >
      {state.startup.length === 0 && <p className="empty">Nobody has looked in here yet.</p>}
      <ul className="switches">
        {inBreakerOrder(state.startup).map((item) => (
          <Breaker key={item.id} item={item} act={act} asking={asking === item.id} ask={(on) => { act.forget(); setAsking(on ? item.id : null); }} />
        ))}
      </ul>
    </Near>
  );
}

function Breaker({ item, act, asking, ask }: { item: StartupItem; act: ReturnType<typeof useAct>; asking: boolean; ask(on: boolean): void }) {
  const password = usePassword();
  const change = flip(item);
  const caged = change?.request.action === "daemon_remove";
  return (
    <li data-off={!item.on || undefined}>
      <button type="button" className="breaker" role="switch" aria-checked={item.on} disabled={!change || act.busy} aria-label={`${item.name}: ${item.on ? "on" : "off"}`} onClick={() => ask(!asking)}><i aria-hidden="true" /></button>
      <div className="breaker-label">
        <p><b>{item.name}</b></p>
        <p className="help">{startsAs(item)}</p>
        {item.protected && <p className="tape">Taped over: {item.protected.reason}</p>}
        {item.orphan && <p className="red-tag">{item.program ? "Its app is gone" : "Its program is missing"}</p>}
        {!change && !item.protected && item.from !== "apple" && <p className="help">{item.root && !item.on ? "If it's in the cage, it can be put back from there." : "Only its own app or System Settings can change this one."}</p>}
        {asking && change && (
          <div className="fields confirm-flip">
            <p>{caged ? `Stop ${item.name} and put it in the cage? It can come out again.` : item.on ? `Turn off ${item.name}? It won't start with the Mac any more.` : `Turn ${item.name} on again?`}</p>
            {change.admin && <Password password={password} />}
            <div className="buttons">
              <button
                type="button" className="ink" disabled={act.busy || (change.admin && !password.typed)}
                onClick={() => act.act([change.request], { password: change.admin ? password.take : undefined, done: () => ask(false) })}
              >{act.busy ? "One moment…" : caged ? "Put it away" : item.on ? "Turn off" : "Turn on"}</button>
              <button type="button" className="quiet" onClick={() => ask(false)}>Never mind</button>
            </div>
          </div>
        )}
      </div>
    </li>
  );
}
