// What's on a screen: the tech's computer, and the oscilloscope that keeps every number's history.
import { useState } from "react";
import { Near, Scroll } from "../../near/near.tsx";
import { BACK, Chart, goTo, history, inUnit, Meter, RANGES, Sparkline, takeWanted, valueOf, want, type Close, type Range } from "./panels-shared.tsx";
import { address } from "./where.ts";
import { bytes, update, useBasement, type Mode, type Series } from "./sample.ts";

const PROGRAMS = ["How the Mac is doing", "Settings"] as const;

export function Computer({ close }: Close) {
  const [program, setProgram] = useState<(typeof PROGRAMS)[number]>(PROGRAMS[0]);
  const data = useBasement();
  return (
    <Near
      kind="monitor tech-screen" label="The tech's computer" close={close} back={BACK} split
      head={
        <>
          <h2>{data.tech.name}'s computer</h2>
          <div className="programs" role="group" aria-label="Programs">
            {PROGRAMS.map((name) => <button key={name} type="button" aria-pressed={name === program} onClick={() => setProgram(name)}>{name}</button>)}
          </div>
        </>
      }
    >
      {program === PROGRAMS[0] ? <Doing /> : <Settings />}
    </Near>
  );
}

function Doing() {
  const data = useBasement();
  const { orders, happenings, processes } = data;
  const top = [...processes].filter(({ pid }) => pid > 0).sort((a, b) => b.memory - a.memory).slice(0, 5);
  return (
    <div className="program">
      <Scroll className="doing" label="How the Mac is doing">
        <p className="headline" data-health={data.paused ? "paused" : data.health}>
          <i aria-hidden="true" />
          {data.paused ? "Paused: the tech only watches" : data.headline}
        </p>
        <ul className="tiles">
          {data.series.map((series) => (
            <li key={series.id}>
              <button type="button" onClick={() => want(series.id)} aria-label={`${series.name}: ${valueOf(series.id, data)}. Show its history`}>
                <span className="tile-name">{series.name}</span>
                <b>{valueOf(series.id, data)}</b>
                <Sparkline points={series.points} label={`${series.name}, the last hour`} />
                <span className="help">{series.where}</span>
              </button>
            </li>
          ))}
        </ul>
        <div className="duo">
          <section className="fields">
            <h3>Waiting for you</h3>
            {orders.length === 0 ? <p className="help">Nothing. The tech brings work orders to the help desk when he needs you.</p> : (
              <ul className="lines">
                {orders.map((order) => (
                  <li key={order.id}>
                    <a href={address("orders")}>{order.title}</a>
                    {order.admin && <span className="help"> · needs your password, here only</span>}
                  </li>
                ))}
              </ul>
            )}
            <h3>Lately</h3>
            <ul className="lines">
              {happenings.slice(-4).reverse().map((happening) => (
                <li key={happening.id}><time>{happening.at}</time> {happening.text}{happening.result && <span className="help"> → {happening.result}</span>}</li>
              ))}
            </ul>
            <a className="quiet" href={address("printer")}>The whole printout</a>
          </section>
          <section className="fields">
            <h3>Using the most memory</h3>
            <ol className="lines">
              {top.map((process) => (
                <li key={process.pid} className="row-between"><span>{process.name}</span><b>{bytes(process.memory)}</b></li>
              ))}
            </ol>
            <a className="quiet" href={address("switchboard")}>All programs, at the switchboard</a>
          </section>
        </div>
      </Scroll>
    </div>
  );
}

const MODES: { id: Mode; name: string; what: string }[] = [
  { id: "observe", name: "Observe", what: "He looks and suggests, and does nothing by himself." },
  { id: "assist", name: "Assist", what: "He does what a rule allows, and asks you for everything else." },
  { id: "autopilot", name: "Autopilot", what: "Small fixes that can be undone happen by themselves, and you hear about them. Bigger ones still wait for you." },
];

function Settings() {
  const data = useBasement();
  const { settings, tech } = data;
  const [quiet, setQuiet] = useState(settings.quiet);
  return (
    <div className="program">
      <Scroll className="duo" label="Settings">
        <div className="fields">
          <fieldset className="pick">
            <legend>How much he may do by himself</legend>
            {MODES.map((mode) => (
              <label key={mode.id} className="check">
                <input type="radio" name="mode" checked={data.mode === mode.id} onChange={() => update(() => ({ mode: mode.id }))} />
                <span><b>{mode.name}</b> <span className="help">{mode.what}</span></span>
              </label>
            ))}
          </fieldset>
          <p className="help">Autopilot can only be turned on here, never from Discord.</p>
          <label>
            Quiet hours
            <input value={quiet} onChange={(event) => setQuiet(event.target.value)} />
          </label>
          <h3>Discord</h3>
          <p>{settings.discord}. Work orders that need your password say "only in the basement" there.</p>
        </div>
        <div className="fields">
          <h3>{tech.name}, the tech</h3>
          <p>{settings.model}.</p>
          <p className="row-between"><span>Your plan's 5-hour window</span><b>{Math.round(tech.usage * 100)}% used</b></p>
          <Meter share={tech.usage} label="5-hour window" />
          <p className="help">He's a compAIny agent like the others, without commands or files: he can only look through the basement's own tools and write work orders.</p>
          <h3>What macOS lets him do</h3>
          <ul className="lines">
            {settings.permissions.map((permission) => (
              <li key={permission.name}><b>{permission.name}: {permission.granted ? "given" : "not given"}.</b> <span className="help">{permission.note}</span></li>
            ))}
          </ul>
          <h3>About</h3>
          <p className="help">The basement took over from mac-commander. It runs inside compAIny, so while compAIny restarts after a merge, nobody watches the Mac for those few seconds.</p>
        </div>
      </Scroll>
    </div>
  );
}

// ---- History ---------------------------------------------------------------

export function History({ first, close }: Close & { first: Series["id"] }) {
  const data = useBasement();
  const [chosen, setChosen] = useState<Series["id"]>(() => takeWanted() ?? first);
  const [range, setRange] = useState<Range>("1h");
  const series = data.series.find(({ id }) => id === chosen)!;
  const points = history(series, range);
  const [low, high] = [Math.min(...points), Math.max(...points)];
  const mean = points.reduce((sum, p) => sum + p, 0) / points.length;
  const last = RANGES.find(({ id }) => id === range)!.last;
  return (
    <Near
      kind="scope" label={`History of ${series.name}`} close={close} back={BACK}
      head={
        <>
          <h2>{series.name}</h2>
          <p className="scope-where">{series.where}</p>
        </>
      }
      foot={
        <div className="scope-knobs">
          <div className="programs" role="group" aria-label="What to show">
            {data.series.map(({ id, name }) => <button key={id} type="button" aria-pressed={id === chosen} onClick={() => setChosen(id)}>{name}</button>)}
          </div>
          <div className="programs" role="group" aria-label="How far back">
            {RANGES.map(({ id, name }) => <button key={id} type="button" aria-pressed={id === range} onClick={() => setRange(id)}>{name}</button>)}
          </div>
        </div>
      }
    >
      <div className="scope-screen">
        <Chart points={points} label={`${series.name} over ${last}, from ${inUnit(series, low)} to ${inUnit(series, high)}`} />
        <dl className="scope-readout">
          <div><dt>Now</dt><dd>{valueOf(series.id, data)}</dd></div>
          <div><dt>Lowest</dt><dd>{inUnit(series, low)}</dd></div>
          <div><dt>Highest</dt><dd>{inUnit(series, high)}</dd></div>
          <div><dt>On average</dt><dd>{inUnit(series, mean)}</dd></div>
        </dl>
        <p className="help">Over {last}. {range === "5m" || range === "1h" ? "Every few seconds while you're watching." : "One point every few minutes, kept for 90 days."}</p>
        <button type="button" className="quiet" onClick={() => goTo("computer")}>Everything on one screen</button>
      </div>
    </Near>
  );
}
