// The computer on the owner's desk: today's usage, the look of the office, and settings.
import { useState } from "react";
import { OPTIONAL_ROLES, type Agent, type Company, type OptionalRole } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link } from "../lib/router.tsx";
import { overLimit } from "../lib/room.ts";
import { ROLE_NAMES, teamOf } from "../lib/text.ts";
import type { Close } from "../office.tsx";
import { money, Problem, sendOnEnter, useAction, useDraft } from "../ui.tsx";
import { SaveRow, useEdits } from "./form.tsx";
import { Near } from "./near.tsx";
import { Meter, PlanLimits } from "./plan.tsx";
import { AgentForm, CompanyForm } from "./settings.tsx";

const PROGRAMS = ["Today", "Office", "Team", "Company"] as const;

export function Computer({ state, close }: Close) {
  const [program, setProgram] = useState<(typeof PROGRAMS)[number]>("Today");
  const company = state.company!;
  const team = teamOf(Object.values(state.agents));
  return (
    <Near
      kind="monitor" label="Your computer" close={close}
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
      <div hidden={program !== "Today"}><Today company={company} /></div>
      <div hidden={program !== "Office"}><Look company={company} /></div>
      <div hidden={program !== "Team"}>
        <p className="help">A change takes effect the next time they start something.</p>
        {team.map((agent) => <AgentForm key={agent.id} agent={agent} />)}
        {OPTIONAL_ROLES.map((role) => <Staff key={role} role={role} company={company} agent={team.find((agent) => agent.role === role)} />)}
      </div>
      <div hidden={program !== "Company"}><CompanyForm company={company} /></div>
    </Near>
  );
}

const WORK: Record<OptionalRole, string> = {
  reviewer: "Reads the code of every task before QA tests it. This adds some time and usage to each card.",
  infosec: "Checks every finished card for security problems. This adds some time and usage to each card.",
  uiux: "Shows you a mock-up of new screens, then builds them. They only work on cards that change what people see.",
  muse: "Looks at your project every morning and suggests up to three ideas. Only you can make one a card. This uses about one short turn a day.",
  janitor: "Throws away old builds every night, when no card is in progress. Only what's on your list. This uses no Claude at all.",
  coach: "Reads every Monday why work was sent back, tells you how the week went, and suggests at most one change to the project that keeps a mistake from happening again. Only you can make it a card. This uses about one short turn a week.",
};
/** What happens to their work when they leave. */
const LEFT: Record<OptionalRole, string> = {
  reviewer: "any check they haven't finished is skipped.",
  infosec: "any check they haven't finished is skipped.",
  uiux: "any mock-up they haven't finished is skipped.",
  muse: "their ideas stay on the board.",
  janitor: "nothing is thrown away any more. Your list stays.",
  coach: "their suggestions stay on the ideas board.",
};

/** Somebody the company can do without. `agent` is who does it now. */
function Staff({ role, company, agent }: { role: OptionalRole; company: Company; agent: Agent | undefined }) {
  const { live } = useApp();
  const { busy, error, run } = useAction();
  return (
    <section className="fields" aria-labelledby={`staff-${role}`}>
      <h3 id={`staff-${role}`}>{agent ? `${agent.name}'s job` : ROLE_NAMES[role]}</h3>
      <p>{WORK[role]}</p>
      {agent && <p className="help" id={`let-go-${role}`}>If you let them go, {LEFT[role]}</p>}
      <Problem text={error} />
      <div className="buttons">
        <button
          type="button" className="plain" disabled={busy} aria-describedby={agent && `let-go-${role}`}
          onClick={() => run(async () => live.put({ type: "agent.updated", agent: await api.staff(company.id, { role, hired: !agent }) }))}
        >
          {agent ? `Let ${agent.name} go` : `Hire ${role === "infosec" ? "" : "a "}${ROLE_NAMES[role]}`}
        </button>
      </div>
    </section>
  );
}

function Today({ company }: { company: Company }) {
  const { companies, status, live } = useApp();
  const today = companies?.find((summary) => summary.company.id === company.id)?.todayUsd;
  const limit = company.settings.dailyBudgetUsd;
  const form = useEdits({ budget: String(limit) });
  return (
    <>
      <h3>Used today</h3>
      {today !== undefined && (
        <>
          <Meter share={limit > 0 ? today / limit : 1} label="Today's limit" />
          <p>About {money(today)} of {money(limit)}. {overLimit(company, today) && "Nothing new starts until tomorrow, or until you raise the limit."}</p>
        </>
      )}
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async () => live.put({ type: "company.updated", company: await api.updateCompany(company.id, { settings: { dailyBudgetUsd: Number(form.values.budget) } }) }));
        }}
      >
        <label>
          Stop for the day at, in dollars
          <input type="number" min="0" step="any" required value={form.values.budget} aria-describedby="budget-help" onChange={(event) => form.set({ budget: event.target.value })} />
        </label>
        <p className="help" id="budget-help">An estimate at API prices. You aren't billed for it, since agents run on your Claude plan.</p>
        <SaveRow form={form} />
      </form>
      <h3>Your Claude plan</h3>
      {status && <PlanLimits status={status} />}
      <p className="help">What goes for the whole building is at the <Link to="/settings">front desk</Link>.</p>
    </>
  );
}

/** What the office looks like, and a designer to change it. */
function Look({ company }: { company: Company }) {
  const { live } = useApp();
  const [wish, setWish] = useDraft(`wish:${company.id}`);
  const order = useAction();
  const remove = useAction();
  const { theme, decorating } = company;
  const busy = decorating?.state === "queued" || decorating?.state === "working";
  return (
    <>
      <h3>{theme ? "This office" : "Nobody has decorated yet"}</h3>
      <p>{theme ? theme.idea : "A designer can look at your project and make an office that fits it."}</p>
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void order.run(async () => {
            live.put({ type: "company.updated", company: await api.decorate(company.id, { wish: wish.trim() || undefined }) });
            setWish("");
          });
        }}
      >
        <label>
          What would you like? You can leave this empty.
          <textarea rows={3} value={wish} placeholder="Cosy, with lots of plants" onChange={(event) => setWish(event.target.value)} onKeyDown={sendOnEnter} />
        </label>
        {decorating?.state === "failed" && !order.error && <Problem text={`The designer couldn't finish. ${decorating.error ?? ""}`} />}
        <Problem text={order.error ?? remove.error} />
        <div className="buttons">
          <button className="ink" disabled={busy || order.busy}>{theme ? "Redecorate" : "Decorate"}</button>
          {theme && !busy && (
            <button type="button" className="quiet" onClick={() => remove.run(async () => live.put({ type: "company.updated", company: await api.updateCompany(company.id, { theme: null }) }))}>
              Take it all down
            </button>
          )}
        </div>
        <p role="status">{decorating?.state === "queued" ? "The designer starts as soon as there's time." : decorating?.state === "working" && "The designer is at work. You can close this. The office changes when it's ready."}</p>
      </form>
    </>
  );
}
