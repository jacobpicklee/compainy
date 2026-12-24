// The basement's hardware, held close: the switchboard, the junk corner, the cabinet, the
// breaker box, the padlocks, the patch panel, the cables, the dial and the lift.
import { useState } from "react";
import { Near } from "../../near/near.tsx";
import { BACK, note, Password, type Close } from "./panels-shared.tsx";
import { address } from "./where.ts";
import { bytes, percent, rate, update, useBasement, type Mode, type Process, type StartupItem } from "./sample.ts";

// ---- The switchboard -------------------------------------------------------

const SORTS = [
  { id: "cpu", name: "CPU", value: (p: Process) => p.cpu, text: (p: Process) => percent(p.cpu) },
  { id: "memory", name: "Memory", value: (p: Process) => p.memory, text: (p: Process) => bytes(p.memory) },
  { id: "disk", name: "Disk", value: (p: Process) => p.disk, text: (p: Process) => (p.disk ? rate(p.disk) : "–") },
  { id: "energy", name: "Energy", value: (p: Process) => p.energy, text: (p: Process) => p.energy.toFixed(1) },
] as const;

export function Switchboard({ close }: Close) {
  const { processes } = useBasement();
  const [sort, setSort] = useState<(typeof SORTS)[number]["id"]>("memory");
  const [open, setOpen] = useState<number | null>(null);
  const [sure, setSure] = useState<number | null>(null);
  const by = SORTS.find(({ id }) => id === sort)!;
  const shown = [...processes].sort((a, b) => by.value(b) - by.value(a));
  const quit = (process: Process, force: boolean) => {
    update((now) => ({ processes: now.processes.filter(({ pid }) => pid !== process.pid) }));
    note(
      { who: "you", kind: "done", text: `${force ? "Force quit" : "Quit"} ${process.name}`, result: `${bytes(process.memory)} freed` },
      { tool: force ? "process.kill" : "app.quit", tier: force ? "T2" : "T1", what: process.name, decision: "approved", by: "you in the basement", result: "Quit", undo: process.kind === "app" ? `Open ${process.name} again` : undefined },
    );
    setOpen(null);
    setSure(null);
  };
  return (
    <Near
      kind="switchboard" label="The switchboard" close={close} back={BACK}
      head={
        <>
          <h2>The switchboard</h2>
          <p className="help">Every plug is a program. A lamp burns brighter the harder it works.</p>
          <div className="filter brass" role="group" aria-label="Sort by">
            {SORTS.map(({ id, name }) => <button key={id} type="button" aria-pressed={id === sort} onClick={() => setSort(id)}>{name}</button>)}
          </div>
        </>
      }
    >
      <ul className="plugs">
        {shown.map((process) => {
          const share = Math.min(1, by.value(process) / Math.max(1e-9, by.value(shown[0]!)));
          const expanded = open === process.pid;
          return (
            <li key={process.pid} data-open={expanded || undefined}>
              <button type="button" className="plug" aria-expanded={expanded} onClick={() => setOpen(expanded ? null : process.pid)}>
                <i className="lamp" style={{ opacity: 0.25 + share * 0.75 }} aria-hidden="true" />
                <span className="plug-name">{process.name}{process.kind === "system" && <span className="help"> · macOS</span>}</span>
                <b>{by.text(process)}</b>
              </button>
              {expanded && (
                <div className="plug-detail">
                  <p className="path">{process.path}</p>
                  {process.parents.length > 0 && <p className="help">Started by {process.parents.join(" ← ")}</p>}
                  <p className="help">CPU {percent(process.cpu)} · memory {bytes(process.memory)}{process.idle ? ` · not used for ${process.idle} h` : ""}</p>
                  {process.protected ? (
                    <p className="tag">Do not unplug: {process.protected}</p>
                  ) : process.pid === 0 ? (
                    <p className="help">macOS doesn't let anyone measure these one by one.</p>
                  ) : sure === process.pid ? (
                    <div className="buttons">
                      <span>Force quit loses anything unsaved in {process.name}.</span>
                      <button type="button" className="ink danger" onClick={() => quit(process, true)}>Force quit</button>
                      <button type="button" className="quiet" onClick={() => setSure(null)}>Never mind</button>
                    </div>
                  ) : (
                    <div className="buttons">
                      <button type="button" className="ink" onClick={() => quit(process, false)}>Quit</button>
                      <button type="button" className="plain" onClick={() => setSure(process.pid)}>Force quit</button>
                    </div>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
    </Near>
  );
}

// ---- The junk corner and the cage ------------------------------------------

export function Junk({ close, cage }: Close & { cage?: boolean }) {
  const data = useBasement();
  const [tab, setTab] = useState<"junk" | "cage">(cage ? "cage" : "junk");
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [step, setStep] = useState<"pick" | "preview" | "swept">("pick");
  const [freed, setFreed] = useState(0);
  const [password, setPassword] = useState("");
  const chosen = data.reclaimable.filter(({ id }) => picked.has(id));
  const total = chosen.reduce((sum, { bytes: size }) => sum + size, 0);
  const sweep = () => {
    update((now) => ({
      reclaimable: now.reclaimable.filter(({ id }) => !picked.has(id)),
      metrics: { ...now.metrics, disk: { ...now.metrics.disk, free: now.metrics.disk.free + total } },
      headline: `All normal · ${bytes(now.metrics.disk.free + total)} free · pressure normal`,
    }));
    note(
      { who: "you", kind: "done", text: `Swept ${chosen.map(({ name }) => name.split(",")[0]).join(", ")}`, result: `${bytes(total)} freed, measured` },
      { tool: "storage_clean", tier: chosen.some(({ tier }) => tier === "T2") ? "T2" : "T1", what: chosen.map(({ name }) => name).join("; "), decision: "approved", by: "you in the basement", result: `${bytes(total)} freed`, undo: chosen.some(({ how }) => how.includes("Trash")) ? "Put back from the Trash" : undefined },
    );
    setFreed(total);
    setPicked(new Set());
    setStep("swept");
  };
  const disk = data.metrics.disk;
  const used = disk.total - disk.free;
  return (
    <Near
      kind="junk" label={tab === "junk" ? "The junk corner" : "The cage"} close={close} back={BACK}
      head={
        <>
          <h2>{tab === "junk" ? "The junk corner" : "The cage"}</h2>
          <div className="tabs" role="tablist">
            <button type="button" role="tab" aria-selected={tab === "junk"} onClick={() => setTab("junk")}>Junk</button>
            <button type="button" role="tab" aria-selected={tab === "cage"} onClick={() => setTab("cage")}>Cage</button>
          </div>
        </>
      }
      foot={tab === "junk" && step !== "swept" ? (
        <div className="buttons">
          {step === "pick" ? (
            <button type="button" className="ink" disabled={picked.size === 0} onClick={() => setStep("preview")}>See what goes{total ? ` (${bytes(total)})` : ""}</button>
          ) : (
            <>
              <button type="button" className="ink" onClick={sweep}>Sweep it up</button>
              <button type="button" className="quiet" onClick={() => setStep("pick")}>Back to picking</button>
            </>
          )}
        </div>
      ) : undefined}
    >
      {tab === "junk" ? (
        step === "swept" ? (
          <div className="swept">
            <p className="big">{bytes(freed)} freed.</p>
            <p>Measured: free space before and after, not guessed. What went to the Trash can be put back from the logbook.</p>
            <button type="button" className="plain" onClick={() => setStep("pick")}>Look again</button>
          </div>
        ) : step === "preview" ? (
          <div className="fields">
            <h3>This is what goes</h3>
            <ul className="boxes">
              {chosen.map((kind) => (
                <li key={kind.id}>
                  <p><b>{kind.name}</b> · {bytes(kind.bytes)}, {kind.items} {kind.items === 1 ? "item" : "items"}</p>
                  <p className="help">{kind.how}</p>
                  {kind.sample.map((path) => <p key={path} className="path">{path}</p>)}
                </li>
              ))}
            </ul>
            <p className="help">Nothing inside your projects is ever swept: their build leftovers are each company's Janitor's.</p>
          </div>
        ) : (
          <div className="fields">
            <div className="volume">
              <p className="row-between"><span>{data.volumes[0]?.name ?? "The Mac's disk"}</span><b>{bytes(disk.free)} free of {bytes(disk.total)}</b></p>
              <div className="meter" role="img" aria-label={`${percent(used / disk.total)} full`}><i style={{ width: `${(used / disk.total) * 100}%` }} /></div>
            </div>
            <h3>What could go</h3>
            {data.reclaimable.length === 0 && <p className="help">Nothing left in the corner.</p>}
            <ul className="boxes">
              {data.reclaimable.map((kind) => (
                <li key={kind.id}>
                  <label className="check">
                    <input type="checkbox" checked={picked.has(kind.id)} onChange={() => setPicked((now) => { const next = new Set(now); if (!next.delete(kind.id)) next.add(kind.id); return next; })} />
                    <span><b>{kind.name}</b> <span className="size">{bytes(kind.bytes)}</span></span>
                  </label>
                  <p className="help">{kind.how}</p>
                  <p className="path">{kind.sample[0]}</p>
                </li>
              ))}
            </ul>
          </div>
        )
      ) : (
        <div className="fields">
          <p>What was put away instead of deleted, so it can come back. Things from outside your home folder are in a cage only root can open.</p>
          {data.cage.length === 0 && <p className="help">The cage is empty.</p>}
          <ul className="boxes">
            {data.cage.map((item) => (
              <li key={item.id}>
                <p><b>{item.name}</b> · {bytes(item.bytes)}</p>
                <p className="path">{item.from}</p>
                <p className="help">{item.when === "not yet" ? "Waiting for your yes on a work order." : `Put away ${item.when}.`}</p>
                {item.when !== "not yet" && (
                  <div className="fields">
                    {item.root && <Password id={`cage-${item.id}`} value={password} onChange={setPassword} />}
                    <div className="buttons">
                      <button
                        type="button" className="plain" disabled={item.root && !password}
                        onClick={() => {
                          update((now) => ({ cage: now.cage.filter(({ id }) => id !== item.id) }));
                          note({ who: "you", kind: "done", text: `Put back ${item.name}` }, { tool: "quarantine_restore", tier: "T2", what: item.from, decision: "approved", by: "you in the basement", result: "Back where it was" });
                        }}
                      >Put back</button>
                    </div>
                  </div>
                )}
                {item.when === "not yet" && <a className="quiet" href={address("orders")}>See the work order</a>}
              </li>
            ))}
          </ul>
        </div>
      )}
    </Near>
  );
}

// ---- The parts cabinet -----------------------------------------------------

export function Cabinet({ close }: Close) {
  const { drawers } = useBasement();
  const [open, setOpen] = useState(drawers[0]!.id);
  const [refreshed, setRefreshed] = useState<string | null>(null);
  const drawer = drawers.find(({ id }) => id === open)!;
  return (
    <Near
      kind="cabinet" label="The parts cabinet" close={close} back={BACK}
      head={
        <>
          <h2>The parts cabinet</h2>
          <div className="drawers" role="tablist" aria-label="Drawers">
            {drawers.map(({ id, name }) => <button key={id} type="button" role="tab" aria-selected={id === open} onClick={() => setOpen(id)}><i aria-hidden="true" />{name}</button>)}
          </div>
        </>
      }
      foot={
        <div className="buttons">
          <button type="button" className="plain" disabled={refreshed === open} onClick={() => setRefreshed(open)}>{refreshed === open ? "Looked just now" : "Look again"}</button>
          <span className="help">Once a minute at most, so the Mac stays quiet.</span>
        </div>
      }
    >
      <dl className="parts" role="tabpanel" aria-label={drawer.name}>
        {drawer.rows.map((row) => (
          <div key={row.name} data-bad={row.bad || undefined}>
            <dt>{row.name}</dt>
            <dd>{row.value}{row.note && <span className="help"> · {row.note}</span>}</dd>
          </div>
        ))}
      </dl>
    </Near>
  );
}

// ---- The breaker box -------------------------------------------------------

export function Breakers({ close }: Close) {
  const { startup } = useBasement();
  const [asking, setAsking] = useState<string | null>(null);
  const [password, setPassword] = useState("");
  const flip = (item: StartupItem) => {
    update((now) => ({ startup: now.startup.map((one) => (one.id === item.id ? { ...one, on: !one.on } : one)) }));
    note(
      { who: "you", kind: "done", text: `${item.on ? "Turned off" : "Turned on"} ${item.name}`, result: item.on ? "Won't start with the Mac" : "Starts with the Mac again" },
      { tool: item.on ? "startup.disable" : "startup.enable", tier: "T2", what: item.name, decision: "approved", by: "you in the basement", result: "Done", undo: item.on ? `Turn ${item.name} on again` : undefined },
    );
    setAsking(null);
    setPassword("");
  };
  return (
    <Near
      kind="breakers" label="The breaker box" close={close} back={BACK}
      head={<><h2>The breaker box</h2><p className="help">What starts by itself with the Mac. Turning one off is kept for 90 days, so it can be turned on again.</p></>}
    >
      <ul className="switches">
        {startup.map((item) => (
          <li key={item.id} data-off={!item.on || undefined}>
            <button
              type="button" className="breaker" role="switch" aria-checked={item.on} disabled={Boolean(item.protected)}
              aria-label={`${item.name}: ${item.on ? "on" : "off"}`}
              onClick={() => setAsking(asking === item.id ? null : item.id)}
            ><i aria-hidden="true" /></button>
            <div className="breaker-label">
              <p><b>{item.name}</b></p>
              <p className="help">{item.kind} · {item.from === "Gone app" ? "from an app that's gone" : `from ${item.from === "You" ? "you" : item.from === "An app" ? "an app" : "Apple"}`}{item.root ? " · runs as root" : ""}</p>
              {item.protected && <p className="tape">Taped over: {item.protected}</p>}
              {item.orphan && <p className="red-tag">{item.program === "missing" ? "Its program is missing" : "Its app is gone"}</p>}
              {asking === item.id && (
                <div className="fields confirm-flip">
                  <p>{item.on ? `Turn off ${item.name}? It won't start with the Mac any more.` : `Turn ${item.name} on again?`}</p>
                  {item.root && <Password id={`breaker-${item.id}`} value={password} onChange={setPassword} />}
                  <div className="buttons">
                    <button type="button" className="ink" disabled={item.root && !password} onClick={() => flip(item)}>{item.on ? "Turn off" : "Turn on"}</button>
                    <button type="button" className="quiet" onClick={() => setAsking(null)}>Never mind</button>
                  </div>
                </div>
              )}
            </div>
          </li>
        ))}
      </ul>
    </Near>
  );
}

// ---- The padlocks ----------------------------------------------------------

export function Locks({ close }: Close) {
  const { locks, tech } = useBasement();
  return (
    <Near
      kind="pegboard" label="The padlocks" close={close} back={BACK}
      head={<><h2>The padlocks</h2><p className="help">{locks.filter(({ locked }) => !locked).length} of {locks.length} are open.</p></>}
    >
      <ul className="padlocks">
        {locks.map((lock) => (
          <li key={lock.id} data-open={!lock.locked || undefined}>
            <i className="padlock" aria-hidden="true" />
            <div>
              <p><b>{lock.name}</b> · {lock.locked ? "locked" : "open"}</p>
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
  const { ports } = useBasement();
  const open = ports.filter((port) => port.open);
  return (
    <Near
      kind="patchpanel" label="The patch panel" close={close} back={BACK}
      head={<><h2>The patch panel</h2><p className="help">Programs waiting for connections. {open.length ? `${open.length} can be reached from your network; the rest only from this Mac or through Tailscale.` : "None can be reached from your network."}</p></>}
    >
      <ul className="sockets">
        {ports.map((port) => (
          <li key={`${port.port}-${port.address}`} data-open={port.open || undefined}>
            <span className="socket" aria-hidden="true"><i /></span>
            <b className="port">{port.port}</b>
            <span>{port.program}<span className="help"> · {port.open ? "open to your network" : port.address === "Tailscale" ? "through Tailscale" : "this Mac only"}</span></span>
            {port.protected && <span className="tag small">Protected</span>}
          </li>
        ))}
      </ul>
    </Near>
  );
}

// ---- The cables up to the floors -------------------------------------------

const TO: Record<string, string> = { floor: "A compAIny floor", t3: "T3 Code", service: "A service", process: "In use", mac: "macOS" };

export function Cables({ close }: Close) {
  const { guarded, suggested, refusals } = useBasement();
  const [overriding, setOverriding] = useState<string | null>(null);
  return (
    <Near
      kind="tags" label="What's protected" close={close} back={BACK}
      head={<><h2>Do not unplug</h2><p className="help">Each cable runs up to something nobody in the basement may stop, delete or turn off: not the tech, not a rule, not Discord.</p></>}
    >
      <div className="fields">
        <ul className="labels">
          {guarded.map((one) => (
            <li key={one.id} data-to={one.to}>
              <span className="label-kind">{TO[one.to]}</span>
              <b>{one.name}</b>
              <span className="help">{one.why}</span>
            </li>
          ))}
        </ul>
        {suggested.length > 0 && (
          <>
            <h3>Is this yours too?</h3>
            {suggested.map((one) => (
              <div key={one.id} className="labels-question">
                <p><b>{one.name}</b> · <span className="help">{one.why}</span></p>
                <div className="buttons">
                  <button type="button" className="ink" onClick={() => update((now) => ({ suggested: now.suggested.filter(({ id }) => id !== one.id), guarded: [...now.guarded, { id: one.id, name: one.name, to: "service", why: "You said it's yours" }] }))}>Yes, protect it</button>
                  <button type="button" className="quiet" onClick={() => update((now) => ({ suggested: now.suggested.filter(({ id }) => id !== one.id) }))}>No</button>
                </div>
              </div>
            ))}
          </>
        )}
        <h3>Stopped lately</h3>
        {refusals.length === 0 && <p className="help">Nothing.</p>}
        {refusals.map((one) => (
          <div key={one.id} className="labels-question">
            <p><b>{one.what}</b> · <span className="help">{one.at}. Refused: {one.why}.</span></p>
            {overriding === one.id ? (
              <div className="buttons">
                <span>Just this once, only from here. It's written in the logbook.</span>
                <button
                  type="button" className="ink danger"
                  onClick={() => {
                    update((now) => ({ refusals: now.refusals.filter(({ id }) => id !== one.id) }));
                    note({ who: "you", kind: "done", text: `Overrode protection once: ${one.what}` }, { tool: "protected.override", tier: "T2", what: one.what, decision: "approved", by: "you in the basement", result: "Done once" });
                    setOverriding(null);
                  }}
                >Override once</button>
                <button type="button" className="quiet" onClick={() => setOverriding(null)}>Never mind</button>
              </div>
            ) : <button type="button" className="quiet" onClick={() => setOverriding(one.id)}>Override once…</button>}
          </div>
        ))}
      </div>
    </Near>
  );
}

// ---- The dial --------------------------------------------------------------

const POSITIONS: { id: Mode; name: string; what: string; turn: number }[] = [
  { id: "observe", name: "Observe", what: "Only looks and suggests.", turn: -50 },
  { id: "assist", name: "Assist", what: "Follows your rules, asks for the rest.", turn: 0 },
  { id: "autopilot", name: "Autopilot", what: "Fixes small things that can be undone, then tells you.", turn: 50 },
];

export function Dial({ close }: Close) {
  const { mode, paused, tech } = useBasement();
  const position = POSITIONS.find(({ id }) => id === mode)!;
  return (
    <Near kind="dialpanel" label="The dial" close={close} back={BACK} head={<h2>How much may {tech.name} do?</h2>}>
      <div className="fields">
        <div className="knob-row">
          <div className="knob" style={{ rotate: `${position.turn}deg` }} aria-hidden="true"><i /></div>
          <fieldset className="positions">
            <legend className="sr-only">Mode</legend>
            {POSITIONS.map((one) => (
              <label key={one.id} className="check">
                <input type="radio" name="dial" checked={one.id === mode} onChange={() => { update(() => ({ mode: one.id })); note({ who: "you", kind: "done", text: `Turned the dial to ${one.name}` }); }} />
                <span><b>{one.name}</b> <span className="help">{one.what}</span></span>
              </label>
            ))}
          </fieldset>
        </div>
        <p className="help">Autopilot can only be turned on here, never from Discord. Whatever needs your password always waits for you.</p>
        <div className="stop-row">
          <button
            type="button" className={paused ? "big-stop on" : "big-stop"} aria-pressed={paused}
            onClick={() => { update((now) => ({ paused: !now.paused, tech: { ...now.tech, state: "idle", doing: now.paused ? "Back to work" : "Paused by you" } })); note({ who: "you", kind: "done", text: paused ? "Let the tech get back to work" : "Pressed the emergency stop" }); }}
          ><span>{paused ? "Resume" : "Stop"}</span></button>
          <p>{paused ? `${tech.name} is paused: he still watches, but does nothing and answers nothing on his own.` : "The red button pauses everything at once. It also works from Discord with /pause."}</p>
        </div>
      </div>
    </Near>
  );
}

// ---- The lift --------------------------------------------------------------

/** From the top down, as the street stacks them. */
const FLOORS = ["Night Market", "Fernwood", "Kitty"];

export function Lift({ close }: Close) {
  return (
    <Near kind="panel" label="Elevator" close={close} back={BACK}>
      <ol>
        {FLOORS.map((name, i) => (
          <li key={name}><a href={address("street")}><b>{FLOORS.length - i}</b><span>{name}</span></a></li>
        ))}
        <li><a href={address("street")}><b>S</b><span>Street</span></a></li>
        <li><a href={address("basement")} aria-current="true" onClick={(event) => { event.preventDefault(); close(); }}><b>B</b><span>Basement</span></a></li>
      </ol>
    </Near>
  );
}
