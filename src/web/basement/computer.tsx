// The tech's computer: how the Mac is doing, and the settings.
import { useState } from "react";
import type { BasementSettings } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { pendingOrders } from "../lib/basement.ts";
import { memory, NAMELESS, processKey, SERIES, SERIES_IDS, valueOf } from "../lib/basement-text.ts";
import { Link, urls } from "../lib/router.tsx";
import { SaveRow, useEdits } from "../near/form.tsx";
import { Near, Scroll } from "../near/near.tsx";
import { Meter } from "../near/plan.tsx";
import { EFFORTS, MODELS } from "../near/team.tsx";
import { formatWhen, Problem } from "../ui.tsx";
import { MODES, useMode } from "./dial.tsx";
import { BACK, Sparkline, useBasement, type Close } from "./shared.tsx";
import { THING_OF } from "./things.ts";

const PROGRAMS = ["How the Mac is doing", "Settings"] as const;

export function Computer({ close }: Close) {
  const [program, setProgram] = useState<(typeof PROGRAMS)[number]>(PROGRAMS[0]);
  const { state } = useBasement();
  return (
    <Near
      kind="monitor tech-screen" label="The tech's computer" close={close} back={BACK} split
      head={
        <>
          <h2>{state.tech.name}'s computer</h2>
          <div className="programs" role="group" aria-label="Programs">
            {PROGRAMS.map((name) => <button key={name} type="button" aria-pressed={name === program} onClick={() => setProgram(name)}>{name}</button>)}
          </div>
        </>
      }
    >
      <div className="program">{program === PROGRAMS[0] ? <Doing /> : <Settings />}</div>
    </Near>
  );
}

function Doing() {
  const { state } = useBasement();
  const { happenings, processes, notices } = state;
  const orders = pendingOrders(state);
  const top = processes.filter(({ measured }) => measured).sort((a, b) => b.memory - a.memory).slice(0, 5);
  const told = notices.filter(({ level }) => level !== "info").slice(-3).reverse();
  return (
    <Scroll className="doing" label="How the Mac is doing">
      <p className="headline" data-health={state.paused ? "paused" : state.health}>
        <i aria-hidden="true" />
        {state.paused ? `Paused: ${state.tech.name} only watches. ${state.headline}` : state.headline}
      </p>
      <ul className="tiles">
        {SERIES_IDS.map((id) => {
          const history = state.series.find(({ series }) => series === id);
          return (
            <li key={id}>
              <Link to={urls.basement(THING_OF[id])} replace aria-label={`${SERIES[id].name}: ${valueOf(id, state)}. Show its history`}>
                <span className="tile-name">{SERIES[id].name}</span>
                <b>{valueOf(id, state)}</b>
                {history && <Sparkline history={history} metrics={state.metrics} label={`${SERIES[id].name}, the last hour`} />}
                <span className="help">{SERIES[id].where}</span>
              </Link>
            </li>
          );
        })}
      </ul>
      <div className="duo">
        <section className="fields">
          <h3>Waiting for you</h3>
          {orders.length === 0 ? <p className="help">Nothing. The tech brings work orders to the help desk when he needs you.</p> : (
            <ul className="lines">
              {orders.map((order) => (
                <li key={order.id}><Link to={urls.basement("orders")} replace>{order.title}</Link>{order.admin && <span className="help"> · needs your password, here only</span>}</li>
              ))}
            </ul>
          )}
          {told.length > 0 && (
            <>
              <h3>Noticed</h3>
              <ul className="lines">{told.map((notice) => <li key={notice.id}><time>{formatWhen(notice.at)}</time> {notice.text}</li>)}</ul>
            </>
          )}
          <h3>Lately</h3>
          {happenings.length === 0 && <p className="help">Nothing happened yet.</p>}
          <ul className="lines">
            {happenings.slice(-4).reverse().map((happening) => (
              <li key={happening.id}><time>{formatWhen(happening.at)}</time> {happening.text}{happening.result && <span className="help"> → {happening.result}</span>}</li>
            ))}
          </ul>
          <Link className="quiet" to={urls.basement("printer")} replace>The whole printout</Link>
        </section>
        <section className="fields">
          <h3>Using the most memory</h3>
          <ol className="lines">
            {top.map((process) => <li key={processKey(process)} className="row-between"><span>{process.name || NAMELESS}</span><b>{memory(process.memory)}</b></li>)}
          </ol>
          <Link className="quiet" to={urls.basement("switchboard")} replace>All programs, at the switchboard</Link>
        </section>
      </div>
    </Scroll>
  );
}

function Settings() {
  const { state, live } = useBasement();
  const { settings, tech, discord, permissions } = state;
  const dial = useMode();
  const form = useEdits(settings);
  const { values, set } = form;
  const number = (key: "maxNoticesPerHour" | "idleQuitHours" | "dailyBudgetUsd", least: number, most: number) => ({
    type: "number", required: true, min: least, max: most, step: key === "dailyBudgetUsd" ? "any" : 1,
    // An empty field stays empty while something else is typed.
    value: Number.isNaN(values[key]) ? "" : values[key],
    onChange: (event: React.ChangeEvent<HTMLInputElement>) => set({ [key]: event.target.valueAsNumber }),
  });
  return (
    <Scroll className="duo" label="Settings">
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async () => {
            const changed = Object.fromEntries(Object.entries(values).filter(([key, value]) => value !== settings[key as keyof BasementSettings])) as Partial<BasementSettings>;
            await api.updateSettings(changed);
            live.put({ type: "basement.settings", settings: { ...live.getView().state!.settings, ...changed } });
          });
        }}
      >
        <fieldset className="pick" disabled={dial.busy}>
          <legend>How much he may do by himself</legend>
          {MODES.map((mode) => (
            <label key={mode.id} className="check">
              <input type="radio" name="mode" checked={state.mode === mode.id} onChange={() => dial.set({ mode: mode.id })} />
              <span><b>{mode.name}</b> <span className="help">{mode.what}</span></span>
            </label>
          ))}
        </fieldset>
        <Problem text={dial.error} />
        <p className="help">This changes at once. Autopilot can only be turned on here, never from Discord.</p>
        <label>
          Quiet hours
          <input value={values.quietHours} placeholder="23:00-08:00" pattern="([01]\d|2[0-3]):[0-5]\d-([01]\d|2[0-3]):[0-5]\d" title="Two times, such as 23:00-08:00" onChange={(event) => set({ quietHours: event.target.value.trim() })} />
          <span className="help">Only what's critical reaches Discord then. Empty for none.</span>
        </label>
        <div className="agent-fields">
          <label>Notices an hour, at most<input {...number("maxNoticesPerHour", 0, 60)} /></label>
          <label>Apps count as idle after, in hours<input {...number("idleQuitHours", 1, 720)} /></label>
        </div>
        <div className="agent-fields">
          <label>
            Model
            <select value={values.model} onChange={(event) => set({ model: event.target.value })}>
              {Object.entries(MODELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
              {!MODELS[settings.model] && <option value={settings.model}>{settings.model}</option>}
            </select>
          </label>
          <label>
            Effort
            <select value={values.effort} onChange={(event) => set({ effort: event.target.value as BasementSettings["effort"] })}>
              {Object.entries(EFFORTS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            </select>
          </label>
        </div>
        <label>
          Daily limit, in dollars
          <input {...number("dailyBudgetUsd", 0, 1000)} />
          <span className="help">What his work would cost at API prices. It comes out of your plan.</span>
        </label>
        <label className="check">
          <input type="checkbox" checked={values.localOnlyLoopback} onChange={(event) => set({ localOnlyLoopback: event.target.checked })} />
          <span>Work orders that Discord can't answer: only at the Mac itself, not over Tailscale either</span>
        </label>
        <SaveRow form={form} />
      </form>
      <div className="fields">
        <h3>{tech.name}, the tech</h3>
        {tech.usage !== null && (
          <>
            <p className="row-between"><span>Your plan's 5-hour window</span><b>{Math.round(tech.usage * 100)}% used</b></p>
            <Meter share={tech.usage} label="5-hour window" />
          </>
        )}
        <p className="help">He's a compAIny agent like the others, without commands or files: he can only look through the basement's own tools and write work orders.</p>
        <h3>Discord</h3>
        <p>{discord ? `${discord.connected ? "He's in" : "He can't reach"} #${discord.channel.replace(/^#/, "")}${discord.connected ? "" : " right now"}. Work orders that need your password say "only in the basement" there.` : "Not connected. He can only be talked to down here."}</p>
        <h3>What macOS lets him do</h3>
        <ul className="lines">
          {permissions.map(({ name, granted, note }) => <li key={name}><b>{name}: {granted === null ? "not known" : granted ? "given" : "not given"}.</b> <span className="help">{note}</span></li>)}
        </ul>
        <h3>About</h3>
        <p className="help">The basement took over from mac-commander. It runs inside compAIny, so while compAIny restarts after a merge, nobody watches the Mac for those few seconds.</p>
      </div>
    </Scroll>
  );
}
