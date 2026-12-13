import { useState } from "react";
import type { CompanySummary } from "../shared/types.ts";
import { Flag, PageTitle, useApp } from "./app.tsx";
import { api } from "./lib/api.ts";
import { Link, navigate, urls } from "./lib/router.tsx";
import { byRole, count, Notice, Portrait, Problem, useAction } from "./ui.tsx";

export function CompaniesPage() {
  const { companies, companiesError, reloadCompanies } = useApp();
  const [adding, setAdding] = useState(false);

  if (!companies)
    return (
      <>
        <PageTitle title="Your companies" hidden={companiesError !== null} />
        {companiesError ? (
          <Notice title="Couldn't load your companies">
            <p role="alert">{companiesError}</p>
            <p><button type="button" onClick={reloadCompanies}>Try again</button></p>
          </Notice>
        ) : (
          <p className="loading" role="status">Opening up…</p>
        )}
      </>
    );

  if (companies.length === 0)
    return (
      <div className="welcome">
        <PageTitle title="Start your first company" />
        <p className="lead">A company is five Claude agents who share one code folder. You write what you want on cards, and they plan it, build it and test it.</p>
        <ol className="steps">
          <li><strong>Name it and pick a folder.</strong> One company looks after one project.</li>
          <li><strong>Add a card.</strong> A sentence or two is enough. The Project Manager asks when something's unclear.</li>
          <li><strong>Approve the result.</strong> Nothing reaches your main branch before you say so.</li>
        </ol>
        <NewCompany />
      </div>
    );

  return (
    <>
      <div className="page-head">
        <PageTitle title="Your companies" />
        {!adding && <button type="button" className="primary" onClick={() => setAdding(true)}>New company</button>}
      </div>
      {companiesError && <Problem text={`This list may be out of date. ${companiesError}`} />}
      {adding && <NewCompany onClose={() => setAdding(false)} />}
      <ul className="companies">
        {companies.map((summary) => <CompanyCard key={summary.company.id} summary={summary} />)}
      </ul>
    </>
  );
}

function CompanyCard({ summary: { company, agents, openCards, needsYou } }: { summary: CompanySummary }) {
  const { waiting } = useApp();
  const first = waiting.find((item) => item.companyId === company.id);
  const working = agents.filter((agent) => !["idle", "waiting"].includes(agent.activity.state));
  return (
    <li className="box company">
      <h2><Link to={urls.company(company.id)} className="cover">{company.name}</Link></h2>
      <p className="path">{company.repoPath}</p>
      <ul className="lineup" aria-label="Team">
        {[...agents].sort(byRole).map((agent) => (
          <li key={agent.id} className={`role-${agent.role}`}>
            <Portrait agent={agent} size={50} />
            <span className="who">{agent.name}</span>
          </li>
        ))}
      </ul>
      <p>
        {openCards ? count(openCards, "open card") : "No open cards"}.{" "}
        {company.paused ? "Paused." : working.length ? `${working.map((agent) => agent.name).join(" and ")} working.` : "Nobody working right now."}
      </p>
      {needsYou > 0 && (
        <Link className="needs-tag" to={first ? urls.card(company.id, first.number) : urls.company(company.id)}>
          <Flag /> {count(needsYou, "card needs", "cards need")} you
        </Link>
      )}
    </li>
  );
}

function NewCompany({ onClose }: { onClose?: () => void }) {
  const { reloadCompanies } = useApp();
  const [name, setName] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [createRepo, setCreateRepo] = useState(false);
  const [branch, setBranch] = useState("");
  const { busy, error, run } = useAction();
  return (
    <form
      className="box form"
      aria-labelledby="new-company"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          const company = await api.createCompany({ name: name.trim(), repoPath: repoPath.trim(), createRepo, defaultBranch: branch.trim() || undefined });
          reloadCompanies();
          navigate(urls.company(company.id));
        });
      }}
    >
      <h2 id="new-company">New company</h2>
      <label>
        Name
        <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoComplete="off" autoFocus={onClose !== undefined} />
      </label>
      <label>
        Project folder
        <input value={repoPath} onChange={(event) => setRepoPath(event.target.value)} required autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="folder-help" />
      </label>
      <p className="help" id="folder-help">The whole path of a folder with a git repository, such as ~/code/pocket-garden.</p>
      <label className="check">
        <input type="checkbox" checked={createRepo} onChange={(event) => setCreateRepo(event.target.checked)} />
        Create the folder and repository if they don't exist yet
      </label>
      <details className="more">
        <summary>More options</summary>
        <label>
          Branch to start from
          <input value={branch} onChange={(event) => setBranch(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="branch-help" />
        </label>
        <p className="help" id="branch-help">Cards start from this branch and merge back into it. Leave it empty to use the one that's checked out now.</p>
      </details>
      <Problem text={error} />
      <div className="buttons">
        <button className="primary" disabled={busy}>{busy ? "Creating…" : "Create company"}</button>
        {onClose && <button type="button" onClick={onClose}>Never mind</button>}
      </div>
    </form>
  );
}
