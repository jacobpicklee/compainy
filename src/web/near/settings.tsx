// The forms on the office's computer: the company and its team.
import type { Agent, Company, Effort } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { ROLE_NAMES, toLines } from "../lib/text.ts";
import { Portrait } from "./face.tsx";
import { SaveRow, useEdits } from "./form.tsx";

export function CompanyForm({ company }: { company: Company }) {
  const { live } = useApp();
  const form = useEdits({
    name: company.name,
    branch: company.defaultBranch,
    autoMerge: company.settings.autoMerge,
    deployCommand: company.settings.deployCommand ?? "",
    maxQaFailures: String(company.settings.maxQaFailures),
    hosts: company.settings.allowedDomains.join("\n"),
    readPaths: company.settings.readPaths.join("\n"),
    writePaths: company.settings.writePaths.join("\n"),
    copyPaths: company.settings.copyPaths.join("\n"),
  });
  const { values, set } = form;
  return (
    <form
      className="fields"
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
              deployCommand: values.deployCommand.trim(),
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
      <p className="help" id="merge-help">Work that passes QA and the Architect's check goes straight to {company.defaultBranch}. Not possible with a deploy command.</p>

      <label>
        Deploy command
        <input value={values.deployCommand} maxLength={2000} placeholder="scripts/deploy.sh" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="deploy-help" onChange={(event) => set({ deployCommand: event.target.value })} />
      </label>
      <p className="help" id="deploy-help">Runs in the project folder after you approve a card, to put it live. It isn't held back by the sandbox. Leave it empty if approving should only merge.</p>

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

export function AgentForm({ agent }: { agent: Agent }) {
  const { live } = useApp();
  const form = useEdits({ name: agent.name, model: agent.model, effort: agent.effort });
  const { values, set } = form;
  const usesClaude = agent.role !== "janitor";
  return (
    <form
      className="fields"
      aria-labelledby={`agent-${agent.id}`}
      onSubmit={(event) => {
        event.preventDefault();
        void form.save(async () => {
          const updated = await api.updateAgent(agent.id, { ...(usesClaude && values), name: values.name.trim() });
          live.put({ type: "agent.updated", agent: updated });
        });
      }}
    >
      <div className="agent-head">
        <Portrait agent={agent} scale={2} />
        <div>
          <h3 id={`agent-${agent.id}`}>{ROLE_NAMES[agent.role]}</h3>
          {agent.personality && <p className="help">{agent.personality}</p>}
        </div>
      </div>
      <div className="agent-fields">
        <label>Name<input value={values.name} required maxLength={40} autoComplete="off" onChange={(event) => set({ name: event.target.value })} /></label>
        {usesClaude && (
          <>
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
          </>
        )}
      </div>
      <SaveRow form={form} />
    </form>
  );
}
