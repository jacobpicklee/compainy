import { useState, type ReactNode } from "react";
import type { Agent, Company, Effort, EngineStatus } from "../shared/types.ts";
import { PageTitle, useApp } from "./app.tsx";
import { OtherDevices } from "./devices.tsx";
import { api } from "./lib/api.ts";
import { Link, urls } from "./lib/router.tsx";
import type { CompanyState } from "./lib/state.ts";
import { toLines } from "./lib/text.ts";
import { byRole, formatWhen, Portrait, Problem, ROLE_NAMES, useAction } from "./ui.tsx";

/**
 * A form over something that may change underneath it: fields the owner touched
 * keep their text, the others follow the latest value.
 */
function useEdits<T extends object>(source: T) {
  const [edits, setEdits] = useState<Partial<T>>({});
  const [saved, setSaved] = useState(false);
  const action = useAction();
  const values: T = { ...source, ...edits };
  const changed = (Object.keys(edits) as (keyof T)[]).some((key) => edits[key] !== source[key]);
  return {
    values,
    changed,
    saved: saved && !changed,
    busy: action.busy,
    error: action.error,
    set: (change: Partial<T>) => {
      setEdits({ ...edits, ...change });
      setSaved(false);
    },
    save: (work: () => Promise<void>) =>
      action.run(async () => {
        await work();
        setEdits({});
        setSaved(true);
      }),
  };
}

function SaveRow({ form }: { form: { changed: boolean; saved: boolean; busy: boolean; error: string | null } }) {
  return (
    <>
      <Problem text={form.error} />
      <div className="buttons">
        <button className="primary" disabled={!form.changed || form.busy}>{form.busy ? "Saving…" : "Save"}</button>
        <span role="status" className="help">{form.saved && "Saved"}</span>
      </div>
    </>
  );
}

export function CompanySettingsPage({ state }: { state: CompanyState }) {
  if (!state.company) return null;
  const { company } = state;
  return (
    <div className="narrow">
      <p className="back"><Link to={urls.company(company.id)}>Back to {company.name}</Link></p>
      <PageTitle title={`${company.name} settings`} />
      <CompanyForm company={company} />
      <h2>Team</h2>
      <p>A change takes effect the next time they start something.</p>
      {Object.values(state.agents).sort(byRole).map((agent) => <AgentForm key={agent.id} agent={agent} />)}
      <GlobalSettings />
    </div>
  );
}

export function SettingsPage() {
  return (
    <div className="narrow">
      <PageTitle title="Settings" />
      <GlobalSettings />
      <OtherDevices />
      <p>Budgets, auto-merge and your agents' models are set per company. Open a company and choose Company settings.</p>
    </div>
  );
}

function CompanyForm({ company }: { company: Company }) {
  const { live } = useApp();
  const form = useEdits({
    name: company.name,
    branch: company.defaultBranch,
    autoMerge: company.settings.autoMerge,
    budget: String(company.settings.dailyBudgetUsd),
    maxQaFailures: String(company.settings.maxQaFailures),
    hosts: company.settings.allowedDomains.join("\n"),
    readPaths: company.settings.readPaths.join("\n"),
    writePaths: company.settings.writePaths.join("\n"),
    copyPaths: company.settings.copyPaths.join("\n"),
  });
  const { values, set } = form;
  return (
    <form
      className="box form"
      aria-label="Company"
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(async () => {
          const updated = await api.updateCompany(company.id, {
            name: values.name.trim(),
            // The server refuses a new branch while cards are in progress, so only send a real change.
            defaultBranch: values.branch.trim() === company.defaultBranch ? undefined : values.branch.trim(),
            settings: {
              autoMerge: values.autoMerge,
              dailyBudgetUsd: Number(values.budget),
              maxQaFailures: Number(values.maxQaFailures),
              allowedDomains: values.hosts.split(/[\s,]+/).filter(Boolean),
              readPaths: toLines(values.readPaths),
              writePaths: toLines(values.writePaths),
              copyPaths: toLines(values.copyPaths),
            },
          });
          live.put({ type: "company.updated", company: updated });
        });
      }}
    >
      <label>Name<input value={values.name} required maxLength={80} autoComplete="off" onChange={(event) => set({ name: event.target.value })} /></label>
      <dl><dt>Project folder</dt><dd className="path">{company.repoPath}</dd></dl>

      <label>
        Branch that cards merge into
        <input value={values.branch} required autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="branch-help" onChange={(event) => set({ branch: event.target.value })} />
      </label>
      <p className="help" id="branch-help">New cards also start from it. You can change it when no cards are in progress.</p>

      <label className="check">
        <input type="checkbox" checked={values.autoMerge} aria-describedby="merge-help" onChange={(event) => set({ autoMerge: event.target.checked })} />
        Merge finished cards without asking me
      </label>
      <p className="help" id="merge-help">Work that passes QA and the Architect's check goes straight to {company.defaultBranch}.</p>

      <label>
        Daily limit, in dollars of estimated usage
        <input type="number" min="0" step="any" required value={values.budget} aria-describedby="budget-help" onChange={(event) => set({ budget: event.target.value })} />
      </label>
      <p className="help" id="budget-help">No new work starts after this. It's an estimate at API prices: you aren't billed for it, since agents run on your Claude plan.</p>

      <label>
        QA failures before the Architect steps in
        <input type="number" min="1" step="1" required value={values.maxQaFailures} onChange={(event) => set({ maxQaFailures: event.target.value })} />
      </label>

      <label>
        Websites that commands may reach
        <textarea rows={4} value={values.hosts} spellCheck={false} autoCapitalize="off" aria-describedby="hosts-help" onChange={(event) => set({ hosts: event.target.value })} />
      </label>
      <p className="help" id="hosts-help">One host per line, such as registry.npmjs.org. Commands run by the developers and QA can't reach anything else.</p>

      <details className="more">
        <summary>Extra folders</summary>
        <p className="help">Most companies don't need these. Write one path per line.</p>
        <label>
          Folders agents may also read
          <textarea rows={3} wrap="off" value={values.readPaths} spellCheck={false} autoCapitalize="off" aria-describedby="read-help" onChange={(event) => set({ readPaths: event.target.value })} />
        </label>
        <p className="help" id="read-help">Full paths outside the project, such as a folder of shared assets.</p>
        <label>
          Folders commands may also write to
          <textarea rows={3} wrap="off" value={values.writePaths} spellCheck={false} autoCapitalize="off" aria-describedby="write-help" onChange={(event) => set({ writePaths: event.target.value })} />
        </label>
        <p className="help" id="write-help">Full paths outside the project, such as a package cache.</p>
        <label>
          Folders to copy into each new workspace
          <textarea rows={3} wrap="off" value={values.copyPaths} spellCheck={false} autoCapitalize="off" aria-describedby="copy-help" onChange={(event) => set({ copyPaths: event.target.value })} />
        </label>
        <p className="help" id="copy-help">Folders inside the project that git ignores, such as target or node_modules, so builds don't start from nothing.</p>
      </details>
      <SaveRow form={form} />
    </form>
  );
}

const MODELS = [
  ["claude-fable-5-2", "Fable 5.2"],
  ["claude-opus-5-5", "Opus 5.5"],
  ["claude-sonnet-5-5", "Sonnet 5.5"],
  ["claude-haiku-5-5", "Haiku 5.5"],
] as const;
const EFFORTS: [Effort, string][] = [["low", "Low"], ["medium", "Medium"], ["high", "High"], ["xhigh", "Extra high"], ["max", "Highest"]];

function AgentForm({ agent }: { agent: Agent }) {
  const { live } = useApp();
  const form = useEdits({ name: agent.name, model: agent.model, effort: agent.effort });
  const { values, set } = form;
  return (
    <form
      className={`box form agent role-${agent.role}`}
      aria-labelledby={`agent-${agent.id}`}
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(async () => {
          const updated = await api.updateAgent(agent.id, { ...values, name: values.name.trim() });
          live.put({ type: "agent.updated", agent: updated });
        });
      }}
    >
      <Portrait agent={agent} size={50} />
      <div className="agent-head">
        <h3 id={`agent-${agent.id}`} className="who">{ROLE_NAMES[agent.role]}</h3>
        {agent.personality && <p className="help">{agent.personality}</p>}
      </div>
      <div className="agent-fields">
        <label>Name<input value={values.name} required maxLength={40} autoComplete="off" onChange={(event) => set({ name: event.target.value })} /></label>
        <label>
          Model
          <select value={values.model} onChange={(event) => set({ model: event.target.value })}>
            {MODELS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
            {!MODELS.some(([id]) => id === agent.model) && <option value={agent.model}>{agent.model}</option>}
          </select>
        </label>
        <label>
          Effort
          <select value={values.effort} onChange={(event) => set({ effort: event.target.value as Effort })}>
            {EFFORTS.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
          </select>
        </label>
      </div>
      <SaveRow form={form} />
    </form>
  );
}

const LIMIT_NAMES: Record<string, string> = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly Opus limit", seven_day_sonnet: "Weekly Sonnet limit" };

function GlobalSettings() {
  const { status } = useApp();
  return (
    <section aria-labelledby="everywhere">
      <h2 id="everywhere">Every company</h2>
      {status ? <GlobalForm status={status} /> : <p className="loading" role="status">Loading…</p>}
    </section>
  );
}

function GlobalForm({ status }: { status: EngineStatus }) {
  const { live } = useApp();
  const form = useEdits({ turns: String(status.settings.maxConcurrentTurns), percent: String(Math.round(status.settings.usagePauseAt * 100)), memory: String(status.settings.turnMemoryGb ?? "") });
  const { values, set } = form;
  const limits = Object.entries(status.planUsage);
  let held: ReactNode = "Nothing is on hold.";
  if (status.usagePause) held = `New work is on hold${status.usagePause.until ? ` until ${formatWhen(status.usagePause.until)}` : ""}. ${status.usagePause.reason.replace(/\.$/, "")}.`;
  return (
    <>
      <form
        className="box form"
        aria-label="Every company"
        onSubmit={(event) => {
          event.preventDefault();
          void form.save(async () =>
            live.put({ type: "engine.status", status: await api.updateSettings({ maxConcurrentTurns: Number(values.turns), usagePauseAt: Number(values.percent) / 100, turnMemoryGb: values.memory ? Number(values.memory) : null }) }),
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
        <SaveRow form={form} />
      </form>
      <div className="box">
        <h3>Your Claude plan</h3>
        <p>{held}</p>
        {limits.length === 0 ? (
          <p className="help">Limits show up here after an agent's first turn.</p>
        ) : (
          <ul className="limits">
            {limits.map(([type, { utilization, resetsAt }]) => {
              const name = LIMIT_NAMES[type] ?? type.replaceAll("_", " ");
              return (
                <li key={type}>
                  <span>{name}</span>
                  <span>{utilization === null ? "Not known" : `${Math.round(utilization * 100)}% used`}</span>
                  <meter aria-label={name} min={0} max={1} high={status.settings.usagePauseAt} value={utilization ?? 0} />
                  {resetsAt && <span className="help">Resets {formatWhen(resetsAt)}</span>}
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </>
  );
}
