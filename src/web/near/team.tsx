// Everybody who works here, on the office's computer.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { OPTIONAL_ROLES, type Agent, type Company, type Effort, type OptionalRole, type Role } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { ROLE_NAMES, ROLE_ORDER, teamOf } from "../lib/text.ts";
import { Problem, useAction } from "../ui.tsx";
import { Portrait } from "./face.tsx";
import { SaveRow, useEdits } from "./form.tsx";
import { Scroll } from "./near.tsx";

const MODELS: Record<string, string> = {
  "claude-fable-5-2": "Fable 5.2",
  "claude-opus-5-6": "Opus 5.6",
  "claude-opus-5-5": "Opus 5.5",
  "claude-sonnet-5-6": "Sonnet 5.6",
  "claude-sonnet-5-5": "Sonnet 5.5",
  "claude-haiku-5-5": "Haiku 5.5",
};
const EFFORTS: Record<Effort, string> = { low: "Low", medium: "Medium", high: "High", xhigh: "Extra high", max: "Highest" };
const usesClaude = (role: Role) => role !== "janitor";

/** A list of every job, and the one chosen from it. On a phone it's one or the other. */
export function Team({ company, agents, hidden }: { company: Company; agents: Record<string, Agent>; hidden: boolean }) {
  const team = teamOf(Object.values(agents));
  const jobs = ROLE_ORDER.map((role) => ({ role, agent: team.find((agent) => agent.role === role), optional: OPTIONAL_ROLES.find((other) => other === role) }))
    .filter(({ agent, optional }) => agent || optional);
  const [chosen, setChosen] = useState<Role>("pm");
  /** Whether a phone shows who was chosen, instead of the list. */
  const [open, setOpen] = useState(false);
  const [unsaved, setUnsaved] = useState<Role[]>([]);
  const ref = useRef<HTMLDivElement>(null);
  const isFilled = team.some(({ role }) => role === chosen);
  // What was pressed may be gone now, so the focus goes to what took its place. Only what can be seen takes it.
  useEffect(() => {
    const { activeElement, body } = document;
    if (activeElement !== body && activeElement?.checkVisibility()) return;
    for (const part of ["[aria-pressed=true]", ".person:not([hidden] *)"]) ref.current!.querySelector<HTMLElement>(part)?.focus({ preventScroll: true });
  }, [open, isFilled]);
  return (
    <div className="program team" ref={ref} hidden={hidden} data-open={open || undefined}>
      <Scroll className="roster" label="Team">
        <ul>
          {jobs.map(({ role, agent }) => (
            <li key={role}>
              <button type="button" className={agent ? undefined : "free"} aria-pressed={role === chosen} onClick={() => { setChosen(role); setOpen(true); }}>
                {agent ? <Portrait agent={agent} scale={1.5} /> : <i className="nobody" />}
                <span><b>{agent?.name ?? "Nobody yet"}</b> {ROLE_NAMES[role]}{unsaved.includes(role) && ", not saved"}</span>
                {agent && usesClaude(role) && <span>{MODELS[agent.model] ?? agent.model}<br />{EFFORTS[agent.effort]}</span>}
              </button>
            </li>
          ))}
        </ul>
      </Scroll>
      {jobs.map(({ role, agent, optional }) => {
        const page = { hidden: role !== chosen, back: () => setOpen(false) };
        const job = optional && <Job role={optional} company={company} agent={agent} />;
        return agent ? (
          <AgentForm
            key={role} agent={agent} {...page}
            mark={() => {
              setUnsaved((roles) => [...roles, role]);
              return () => setUnsaved((roles) => roles.filter((other) => other !== role));
            }}
          >
            {job}
          </AgentForm>
        ) : (
          <Person key={role} name="Nobody yet" face={<i className="nobody" />} about={ROLE_NAMES[role]} {...page}>{job}</Person>
        );
      })}
    </div>
  );
}

interface Page {
  hidden?: boolean;
  back(): void;
  children: ReactNode;
}

const Person = ({ name, face, about, back, children, hidden }: Page & { name: string; face: ReactNode; about: ReactNode }) => (
  <Scroll className="person fields" label={name} hidden={hidden}>
    <button type="button" className="quiet to-list" onClick={back}>Back to the list</button>
    <div className="person-head">
      {face}
      <div><h3>{name}</h3><p>{about}</p></div>
    </div>
    {children}
  </Scroll>
);

/** `mark` says that something isn't saved yet, and returns how to take that back. */
function AgentForm({ agent, hidden, back, mark, children }: Page & { agent: Agent; mark(): () => void }) {
  const { live } = useApp();
  const form = useEdits({ name: agent.name, model: agent.model, effort: agent.effort });
  const { values, set, changed } = form;
  useEffect(() => (changed ? mark() : undefined), [changed]);
  return (
    <form
      hidden={hidden}
      aria-label={agent.name}
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(async () => {
          const updated = await api.updateAgent(agent.id, { ...(usesClaude(agent.role) && values), name: values.name.trim() });
          live.put({ type: "agent.updated", agent: updated });
        });
      }}
    >
      <Person
        name={agent.name} face={<Portrait agent={agent} scale={4} />} back={back}
        about={<>{ROLE_NAMES[agent.role]}{agent.personality && <span className="help"><br />{agent.personality}</span>}</>}
      >
        <label>Name<input value={values.name} required maxLength={40} autoComplete="off" onChange={(event) => set({ name: event.target.value })} /></label>
        {usesClaude(agent.role) && (
          <>
            <div className="agent-fields">
              <label>
                Model
                <select value={values.model} onChange={(event) => set({ model: event.target.value })}>
                  {Object.entries(MODELS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                  {!MODELS[agent.model] && <option value={agent.model}>{agent.model}</option>}
                </select>
              </label>
              <label>
                Effort
                <select value={values.effort} onChange={(event) => set({ effort: event.target.value as Effort })}>
                  {Object.entries(EFFORTS).map(([id, name]) => <option key={id} value={id}>{name}</option>)}
                </select>
              </label>
            </div>
            <p className="help">A change takes effect the next time they start something.</p>
          </>
        )}
        {children}
      </Person>
      <footer className="foot"><SaveRow form={form} /></footer>
    </form>
  );
}

const WORK: Record<OptionalRole, string> = {
  reviewer: "Reads the code of every finished card, while QA uses the result. This adds some time and usage to each card.",
  infosec: "Checks every finished card for security problems. This adds some time and usage to each card.",
  uiux: "Shows you a mock-up of new screens, and builds the cards that are mostly about what people see.",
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
function Job({ role, company, agent }: { role: OptionalRole; company: Company; agent: Agent | undefined }) {
  const { live } = useApp();
  const { busy, error, run } = useAction();
  return (
    <div className="job">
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
    </div>
  );
}
