// A card from the top floor, for one company, some of them or all.
import { useState, type CSSProperties } from "react";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { listed } from "../lib/text.ts";
import { Near } from "../near/near.tsx";
import { styleOf } from "../office/looks.ts";
import { Problem, sendOnEnter, useAction, useDraft } from "../ui.tsx";
import { deliver } from "./deliver.ts";

export function Send({ companyId, close, onSent }: { companyId?: string; close(): void; onSent(names: string[]): void }) {
  const companies = useApp().companies!;
  const { reloadCompanies } = useApp();
  const [picked, setPicked] = useState<string[]>(() => companies.map(({ company }) => company.id).filter((id) => id === companyId || companies.length === 1));
  const [title, setTitle] = useDraft("suite-card-title");
  const [body, setBody] = useDraft("suite-card-body");
  const { busy, error, run } = useAction();
  const chosen = companies.map(({ company }) => company).filter(({ id }) => picked.includes(id));
  const all = chosen.length === companies.length;

  if (!companies.length)
    return (
      <Near kind="sheet slim" label="Write a card" close={close} back="Back to your suite" head={<h2>Nobody to send it to yet</h2>}>
        <p>Start a company first. Then your cards go down to its team.</p>
        <div className="buttons"><Link to={urls.suite("lease")} replace className="ink">Start a company</Link></div>
      </Near>
    );
  return (
    <Near kind="sheet slim" label="Write a card" close={close} back="Back to your suite" head={<h2>Send a card down</h2>}>
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            const { sent, failed } = await deliver(chosen, ({ id }) => api.createCard(id, { title: title.trim(), body: body.trim() }));
            if (sent.length) reloadCompanies();
            if (failed.length) {
              // Trying again mustn't send a second one to whoever has it already.
              setPicked(failed.map(({ to }) => to.id));
              throw new Error([sent.length > 0 && `Sent to ${listed(sent.map(({ name }) => name))}.`, ...failed.map(({ to, why }) => `${to.name} didn't get it: ${why}`)].filter(Boolean).join(" "));
            }
            setTitle("");
            setBody("");
            onSent(sent.map(({ name }) => name));
            close();
          });
        }}
      >
        <fieldset className="floors">
          <legend>Who is it for?</legend>
          {companies.map(({ company: { id, name, theme, paused } }) => (
            <label key={id} style={{ "--neon": styleOf(theme ?? null).sign } as CSSProperties}>
              <input type="checkbox" checked={picked.includes(id)} disabled={busy} onChange={(event) => setPicked(event.target.checked ? [...picked, id] : picked.filter((other) => other !== id))} />
              <span>{name}{paused && <small> paused</small>}</span>
            </label>
          ))}
          {companies.length > 1 && <button type="button" className="quiet" disabled={busy} onClick={() => setPicked(all ? [] : companies.map(({ company }) => company.id))}>{all ? "None of them" : "All of them"}</button>}
        </fieldset>
        <label>
          What do you want?
          <input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} autoComplete="off" />
        </label>
        <label>
          Anything to know?
          <textarea value={body} rows={6} onChange={(event) => setBody(event.target.value)} onKeyDown={sendOnEnter} />
        </label>
        {chosen.length > 1 && <p className="help">Each company gets a card of its own, and works on it by itself.</p>}
        {chosen.some(({ paused }) => paused) && <p className="help">A paused company keeps the card until you turn its lights on.</p>}
        <Problem text={error} />
        <div className="buttons">
          <button className="ink" disabled={busy || !chosen.length || !title.trim()}>
            {busy ? "Sending…" : !chosen.length ? "Pick a company" : chosen.length === 1 ? `Send to ${chosen[0]!.name}` : `Send to ${all ? "all" : ""} ${chosen.length} companies`.replace("  ", " ")}
          </button>
        </div>
      </form>
    </Near>
  );
}
