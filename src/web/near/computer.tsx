// The computer on the owner's desk: today's usage, the look of the office, and settings.
import { useState } from "react";
import type { Company } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link } from "../lib/router.tsx";
import { overLimit } from "../lib/room.ts";
import type { Close } from "../office.tsx";
import { money, Problem, sendOnEnter, useAction, useDraft } from "../ui.tsx";
import { SaveRow, useEdits } from "./form.tsx";
import { Near, Scroll } from "./near.tsx";
import { Meter, PlanLimits } from "./plan.tsx";
import { CompanyForm } from "./settings.tsx";
import { Team } from "./team.tsx";

const PROGRAMS = ["Today", "Office", "Team", "Company"] as const;

export function Computer({ state, close }: Close) {
  const [program, setProgram] = useState<(typeof PROGRAMS)[number]>("Today");
  const company = state.company!;
  return (
    <Near
      kind="monitor" label="Your computer" close={close} split
      head={
        <>
          <h2>{company.name}</h2>
          <div className="programs" role="group" aria-label="Programs">
            {PROGRAMS.map((name) => <button key={name} type="button" aria-pressed={name === program} onClick={() => setProgram(name)}>{name}</button>)}
          </div>
        </>
      }
    >
      {/* All of them stay open, so nothing that was typed gets lost. */}
      <Today company={company} hidden={program !== "Today"} />
      <Look company={company} hidden={program !== "Office"} />
      <Team company={company} agents={state.agents} hidden={program !== "Team"} />
      <CompanyForm company={company} hidden={program !== "Company"} />
    </Near>
  );
}

function Today({ company, hidden }: { company: Company; hidden: boolean }) {
  const { companies, status, live } = useApp();
  const today = companies?.find((summary) => summary.company.id === company.id)?.todayUsd;
  const limit = company.settings.dailyBudgetUsd;
  const form = useEdits({ budget: String(limit) });
  return (
    <form
      className="program"
      hidden={hidden}
      aria-label="Today"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(async () => live.put({ type: "company.updated", company: await api.updateCompany(company.id, { settings: { dailyBudgetUsd: Number(form.values.budget) } }) }));
      }}
    >
      <Scroll className="duo" label="Today">
        <div className="fields">
          <h3>Used today</h3>
          {today !== undefined && (
            <>
              <Meter share={limit > 0 ? today / limit : 1} label="Today's limit" />
              <p>About {money(today)} of {money(limit)}. {overLimit(company, today) && "Nothing new starts until tomorrow, or until you raise the limit."}</p>
            </>
          )}
          <label>
            Stop for the day at, in dollars
            <input type="number" min="0" step="any" required value={form.values.budget} aria-describedby="budget-help" onChange={(event) => form.set({ budget: event.target.value })} />
          </label>
          <p className="help" id="budget-help">An estimate at API prices. You aren't billed for it, since agents run on your Claude plan.</p>
        </div>
        <div className="fields">
          <h3>Your Claude plan</h3>
          {status && <PlanLimits status={status} />}
          <p>What goes for the whole building is at the <Link to="/settings">front desk</Link>.</p>
        </div>
      </Scroll>
      <footer className="foot"><SaveRow form={form} /></footer>
    </form>
  );
}

/** What the office looks like, and a designer to change it. */
function Look({ company, hidden }: { company: Company; hidden: boolean }) {
  const { live } = useApp();
  const [wish, setWish] = useDraft(`wish:${company.id}`);
  const order = useAction();
  const remove = useAction();
  const { theme, decorating } = company;
  const busy = decorating?.state === "queued" || decorating?.state === "working";
  return (
    <form
      className="program"
      hidden={hidden}
      aria-label="Office"
      onSubmit={(event) => {
        event.preventDefault();
        void order.run(async () => {
          live.put({ type: "company.updated", company: await api.decorate(company.id, { wish: wish.trim() || undefined }) });
          setWish("");
        });
      }}
    >
      <Scroll className="fields" label="Office">
        <h3>{theme ? "This office" : "Nobody has decorated yet"}</h3>
        <p>{theme ? theme.idea : "A designer can look at your project and make an office that fits it."}</p>
        <label>
          What would you like? You can leave this empty.
          <textarea rows={4} value={wish} placeholder="Cosy, with lots of plants" onChange={(event) => setWish(event.target.value)} onKeyDown={sendOnEnter} />
        </label>
      </Scroll>
      <footer className="foot">
        {decorating?.state === "failed" && !order.error && <Problem text={`The designer couldn't finish. ${decorating.error ?? ""}`} />}
        <Problem text={order.error ?? remove.error} />
        <p role="status">{decorating?.state === "queued" ? "The designer starts as soon as there's time." : decorating?.state === "working" && "The designer is at work. You can close this. The office changes when it's ready."}</p>
        <div className="buttons">
          <button className="ink" disabled={busy || order.busy}>{theme ? "Redecorate" : "Decorate"}</button>
          {theme && !busy && (
            <button type="button" className="quiet" onClick={() => remove.run(async () => live.put({ type: "company.updated", company: await api.updateCompany(company.id, { theme: null }) }))}>
              Take it all down
            </button>
          )}
        </div>
      </footer>
    </form>
  );
}
