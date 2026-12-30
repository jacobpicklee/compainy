import { useState } from "react";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { navigate, urls } from "../lib/router.tsx";
import { Problem, useAction } from "../ui.tsx";
import { Near } from "./near.tsx";

/** Signing for the empty floor starts a company. */
export function Lease({ first, close, back = "Back to the street" }: { first: boolean; close(): void; back?: string }) {
  const { reloadCompanies } = useApp();
  const [name, setName] = useState("");
  const [repoPath, setRepoPath] = useState("");
  const [createRepo, setCreateRepo] = useState(false);
  const [branch, setBranch] = useState("");
  const { busy, error, run } = useAction();
  return (
    <Near kind="sheet slim" label="Start a company" close={close} back={back} head={<h2>{first ? "Start your first company" : "Start a company"}</h2>}>
      <p>There's an empty floor. Give it a name and a project to work on, and a team of eight moves in.</p>
      {first && (
        <ol className="steps">
          <li>You write what you want on cards. A sentence or two is enough.</li>
          <li>They build it and check it, and come to your desk when something's unclear.</li>
          <li>You approve the result. Nothing reaches your main branch before you say so.</li>
        </ol>
      )}
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const company = await api.createCompany({ name: name.trim(), repoPath: repoPath.trim(), createRepo, defaultBranch: branch.trim() || undefined });
            reloadCompanies();
            navigate(urls.company(company.id), { replace: true });
          });
        }}
      >
        <label>
          Name on the front
          <input value={name} onChange={(event) => setName(event.target.value)} required maxLength={80} autoComplete="off" />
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
        <div className="buttons"><button className="ink" disabled={busy}>{busy ? "Moving in…" : "Move in"}</button></div>
      </form>
    </Near>
  );
}
