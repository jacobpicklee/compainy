// The logbook: every step anybody took down here, with undo.
import { useEffect, useRef, useState } from "react";
import { AUDIT_PAGE, type AuditRow, type WorkOrder } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { mergeAudit } from "../lib/basement.ts";
import { canUndo, decided } from "../lib/basement-text.ts";
import { Near } from "../near/near.tsx";
import { formatWhen, Problem, useAction, useNow } from "../ui.tsx";
import { BACK, Became, useBasement, type Act, type Close } from "./shared.tsx";

/** How long the owner has to stop typing before the server searches. */
const PAUSE = 300;

export function Logbook({ close }: Close) {
  const { state: { audit } } = useBasement();
  const [query, setQuery] = useState("");
  const words = query.trim();
  /** What the server found, for what it was asked. Without words it's only the older rows. */
  const [found, setFound] = useState<{ words: string; rows: AuditRow[]; end: boolean }>({ words: "", rows: [], end: false });
  const { busy, error, run } = useAction();
  const latest = useRef(words);
  latest.current = words;
  const [failed, setFailed] = useState<string | null>(null);
  useEffect(() => {
    if (!words) return setFound({ words, rows: [], end: false });
    const timer = setTimeout(() => {
      api.audit({ q: words }).then(
        (rows) => {
          if (latest.current !== words) return;
          setFailed(null);
          setFound({ words, rows, end: rows.length < AUDIT_PAGE });
        },
        (problem: Error) => latest.current === words && setFailed(problem.message),
      );
    }, PAUSE);
    return () => clearTimeout(timer);
  }, [words]);

  const searching = found.words !== words;
  const lower = words.toLowerCase();
  const matches = audit.filter((row) => !words || `${row.tool} ${row.what} ${decided(row)} ${row.result}`.toLowerCase().includes(lower));
  // What's here already shows at once. The page's rows are the newest version of each.
  const shown = mergeAudit(searching ? [] : found.rows, matches);
  const oldest = shown.at(-1);
  // New rows only come on top, so a snapshot of less than a page is the whole logbook.
  const end = found.end || (!words && found.rows.length === 0 && audit.length < AUDIT_PAGE);
  const more = () =>
    run(async () => {
      const rows = await api.audit({ before: oldest!.at, ...(words && { q: words }) });
      const known = new Set(shown.map(({ id }) => id));
      if (latest.current === words) setFound({ words, rows: mergeAudit(found.rows, rows), end: rows.length < AUDIT_PAGE || rows.every(({ id }) => known.has(id)) });
    });
  return (
    <Near
      kind="logbook" label="The logbook" close={close} back={BACK}
      head={
        <>
          <h2>The logbook</h2>
          <p className="help">Every step, also the ones that only looked. Nothing is ever crossed out.</p>
          <label className="search">Find<input type="search" value={query} placeholder="Spotify, storage, Discord…" onChange={(event) => setQuery(event.target.value)} /></label>
        </>
      }
    >
      <ol className="log">
        {shown.length === 0 && <li className="blank">{searching && !failed ? "Looking…" : words ? "Nothing like that in the logbook." : "Nothing in it yet."}</li>}
        {shown.map((row) => <Row key={row.id} row={row} />)}
      </ol>
      <div className="log-more">
        <Problem text={failed ?? error} />
        {shown.length > 0 && !searching && !end && <button type="button" className="plain" disabled={busy} onClick={more}>{busy ? "Turning pages…" : "Older pages"}</button>}
      </div>
    </Near>
  );
}

function Row({ row }: { row: AuditRow }) {
  const { live } = useBasement();
  const now = useNow();
  const { busy, error, run } = useAction();
  const [order, setOrder] = useState<WorkOrder | null>(null);
  const became: Pick<Act, "error" | "order"> = { error, order };
  const undo = () =>
    run(async () => {
      const answer = await api.undo(row.id);
      live.put({ type: "basement.order", order: answer });
      setOrder(answer);
    });
  return (
    <li data-decision={row.decision}>
      <time dateTime={new Date(row.at).toISOString()}>{formatWhen(row.at)}</time>
      <div>
        <p><b>{row.what}</b> <span className="help">· {row.tool} · {decided(row)}</span></p>
        <p className="help">{row.result}{row.undone ? " · undone" : row.undo && ` · ${row.undo.label}${row.undo.until === null ? "" : row.undo.until > now ? `, until ${formatWhen(row.undo.until)}` : ": too late now"}`}</p>
        <Became act={became} />
      </div>
      {canUndo(row, now) && !order && <button type="button" className="plain" disabled={busy} aria-label={`Undo: ${row.what}`} onClick={undo}>{busy ? "Undoing…" : "Undo"}</button>}
    </li>
  );
}
