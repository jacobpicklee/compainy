// Just inside the entrance: what goes for every company in the building.
import type { ChristmasSetting } from "../../shared/theme.ts";
import type { EngineStatus } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link } from "../lib/router.tsx";
import { count } from "../lib/text.ts";
import { OtherDevices } from "./devices.tsx";
import { SaveRow, useEdits } from "./form.tsx";
import { Near } from "./near.tsx";
import { PlanLimits } from "./plan.tsx";

export function FrontDesk({ close }: { close(): void }) {
  const { status } = useApp();
  return (
    <Near kind="sheet slim clipboard" label="Front desk" close={close} back="Back to the street" head={<h2>Front desk</h2>}>
      {status ? (
        <>
          <p>
            {status.runningTurns ? `${count(status.runningTurns, "agent")} working in the building` : "Nobody in the building is working"}
            {status.queuedJobs > 0 && `, ${count(status.queuedJobs, "job")} waiting to start`}.
            {status.fake && " This is practice mode, with pretend agents."}
          </p>
          <h3>Your Claude plan</h3>
          <PlanLimits status={status} />
          <h3>House rules</h3>
          <HouseRules status={status} />
        </>
      ) : (
        <p className="help" role="status">Looking for the papers…</p>
      )}
      <OtherDevices />
      <p className="help">A company's own settings are on the computer in its office. For another company, <Link to="/new" replace>rent a floor</Link>.</p>
    </Near>
  );
}

const CHRISTMAS: [ChristmasSetting, string][] = [["auto", "In the season"], ["on", "Always"], ["off", "Never"]];

function HouseRules({ status }: { status: EngineStatus }) {
  const { live } = useApp();
  const { maxConcurrentTurns, usagePauseAt, turnMemoryGb, christmas } = status.settings;
  const form = useEdits({
    turns: String(maxConcurrentTurns), percent: String(Math.round(usagePauseAt * 100)), memory: String(turnMemoryGb ?? ""), christmas: christmas ?? "auto",
  });
  const { values, set } = form;
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(async () =>
          live.put({
            type: "engine.status",
            status: await api.updateSettings({
              maxConcurrentTurns: Number(values.turns), usagePauseAt: Number(values.percent) / 100, turnMemoryGb: values.memory ? Number(values.memory) : null, christmas: values.christmas,
            }),
          }),
        );
      }}
    >
      <label>
        Agents working at the same time
        <input type="number" min="1" step="1" required value={values.turns} onChange={(event) => set({ turns: event.target.value })} />
      </label>
      <label>
        Hold new work at this share of a plan limit, in percent
        <input type="number" min="1" max="100" step="1" required value={values.percent} aria-describedby="pause-help" onChange={(event) => set({ percent: event.target.value })} />
      </label>
      <p className="help" id="pause-help">This keeps some of your Claude plan free for your own use.</p>
      <label>
        Memory one agent's commands may use, in GB
        <input type="number" min="1" step="any" placeholder="Automatic" value={values.memory} aria-describedby="memory-help" onChange={(event) => set({ memory: event.target.value })} />
      </label>
      <p className="help" id="memory-help">Commands that use more are stopped, so they can't crash this computer. Leave it empty to base it on how much memory this computer has.</p>
      <fieldset className="pick">
        <legend>Christmas decorations</legend>
        {CHRISTMAS.map(([value, name]) => (
          <label key={value} className="check"><input type="radio" name="christmas" checked={values.christmas === value} onChange={() => set({ christmas: value })} /> {name}</label>
        ))}
      </fieldset>
      <SaveRow form={form} />
    </form>
  );
}
