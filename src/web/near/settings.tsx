// The company's settings, on the office's computer.
import type { Company } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { toLines } from "../lib/text.ts";
import { SaveRow, useEdits } from "./form.tsx";
import { Scroll } from "./near.tsx";

export function CompanyForm({ company, hidden }: { company: Company; hidden: boolean }) {
  const { live } = useApp();
  const form = useEdits({
    name: company.name,
    branch: company.defaultBranch,
    autoMerge: company.settings.autoMerge,
    deployCommand: company.settings.deployCommand ?? "",
    checkCommand: company.settings.checkCommand ?? "",
    maxQaFailures: String(company.settings.maxQaFailures),
    hosts: company.settings.allowedDomains.join("\n"),
    readPaths: company.settings.readPaths.join("\n"),
    writePaths: company.settings.writePaths.join("\n"),
    copyPaths: company.settings.copyPaths.join("\n"),
  });
  const { values, set } = form;
  return (
    <form
      className="program"
      hidden={hidden}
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
              checkCommand: values.checkCommand.trim(),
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
      <Scroll className="duo" label="Company">
        <div className="fields">
          <label>Name<input value={values.name} required maxLength={80} autoComplete="off" onChange={(event) => set({ name: event.target.value })} /></label>
        </div>
        <div className="fields">
          <label>
            Branch that cards merge into
            <input value={values.branch} required autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="branch-help" onChange={(event) => set({ branch: event.target.value })} />
          </label>
          <p className="help" id="branch-help">New cards also start from it. You can change it when no cards are in progress.</p>
        </div>
        <div className="fields">
          <label>
            Check command
            <input value={values.checkCommand} maxLength={2000} placeholder="scripts/check.sh" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="check-help" onChange={(event) => set({ checkCommand: event.target.value })} />
          </label>
          <p className="help" id="check-help">Has to pass before a card reaches you. It runs in the sandbox once all tasks are finished, for 30 minutes at most. If it fails, the team fixes it. Leave it empty if QA's own testing is enough.</p>
        </div>
        <div className="fields">
          <label>
            Deploy command
            <input value={values.deployCommand} maxLength={2000} placeholder="scripts/deploy.sh" autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="deploy-help" onChange={(event) => set({ deployCommand: event.target.value })} />
          </label>
          <p className="help" id="deploy-help">Runs in the project folder after you approve a card, to put it live. It isn't held back by the sandbox. Leave it empty if approving should only merge.</p>
        </div>
        <div className="fields">
          <label>
            QA failures before the Architect steps in
            <input type="number" min="1" step="1" required value={values.maxQaFailures} onChange={(event) => set({ maxQaFailures: event.target.value })} />
          </label>
        </div>
        <div className="fields">
          <label>
            Websites that commands may reach
            <textarea rows={6} value={values.hosts} spellCheck={false} autoCapitalize="off" aria-describedby="hosts-help" onChange={(event) => set({ hosts: event.target.value })} />
          </label>
          <p className="help" id="hosts-help">One host per line, such as registry.npmjs.org. Commands run by the developers and QA can't reach anything else.</p>
        </div>
        <div className="fields">
          <label className="check">
            <input type="checkbox" checked={values.autoMerge} aria-describedby="merge-help" onChange={(event) => set({ autoMerge: event.target.checked })} />
            Merge finished cards without asking me
          </label>
          <p className="help" id="merge-help">Work that passes QA and the Architect's check goes straight to {company.defaultBranch}. Not possible with a deploy command.</p>
          <div>
            <h4>Project folder</h4>
            <p className="path">{company.repoPath}</p>
          </div>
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
        </div>
      </Scroll>
      <footer className="foot"><SaveRow form={form} /></footer>
    </form>
  );
}
