import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { Idea } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { colourOf, openIdeas } from "../lib/room.ts";
import type { CompanyState } from "../lib/state.ts";
import { count, teamOf } from "../lib/text.ts";
import type { Close } from "../office.tsx";
import { Ago, Problem, Prose, useAction, useDraft } from "../ui.tsx";
import { Near } from "./near.tsx";

/** What Muse and the Coach came up with, for the owner to decide about. */
export function Ideas({ state, close }: Close) {
  /** Decided just now. They stay where they are, to say what became of them. */
  const [fresh, setFresh] = useState<string[]>([]);
  const all = Object.values(state.ideas).sort((a, b) => b.number - a.number);
  const shown = all.filter(({ id, status }) => status === "open" || fresh.includes(id));
  const decided = all.filter((idea) => !shown.includes(idea)).sort((a, b) => b.updatedAt - a.updatedAt);
  const team = teamOf(Object.values(state.agents));
  const muse = team.find(({ role }) => role === "muse");
  const coach = team.find(({ role }) => role === "coach");
  return (
    <Near kind="cork ideas" label="Ideas board" close={close} head={<h2>Ideas</h2>}>
      {openIdeas(state).length === 0 && (
        <p>
          There are no open ideas.{" "}
          {muse ? <>{muse.name} thinks of some every morning, and you can <Link to={urls.person(muse.companyId, muse.id)} replace>ask them</Link> at any time.</>
            : <>A Muse looks at your project and suggests some every morning. You can hire one at <Link to={urls.companySettings(state.company!.id)} replace>your computer</Link>.</>}
          {coach && <> On Mondays, {coach.name} may suggest how to keep a mistake from happening again.</>}
        </p>
      )}
      {shown.length > 0 && <ul>{shown.map((idea) => <IdeaNote key={idea.id} idea={idea} state={state} decide={() => setFresh([...fresh, idea.id])} />)}</ul>}
      {decided.length > 0 && (
        <details>
          <summary>{count(decided.length, "decided idea")}</summary>
          <ul>{decided.map((idea) => <IdeaNote key={idea.id} idea={idea} state={state} />)}</ul>
        </details>
      )}
    </Near>
  );
}

function IdeaNote({ idea, state, decide }: { idea: Idea; state: CompanyState; /** Comes before it's decided. */ decide?(): void }) {
  const { live } = useApp();
  const { busy, error, run } = useAction();
  const [reason, setReason] = useDraft(`pass:${idea.id}`);
  const [passing, setPassing] = useState(reason !== "");
  const card = idea.cardId ? state.cards[idea.cardId] : undefined;
  // The button is gone once it's decided, so its answer gets the focus.
  const outcome = useRef<HTMLParagraphElement>(null);
  const pressed = useRef(false);
  useEffect(() => {
    if (pressed.current) outcome.current?.focus();
    pressed.current = false;
  }, [idea.status]);
  const act = (work: () => Promise<Idea>) => {
    decide?.();
    pressed.current = true;
    void run(async () => live.put({ type: "idea.updated", idea: await work() }));
  };
  const makeCard = () => act(async () => {
    const card = await api.makeCard(idea.id);
    live.put({ type: "card.updated", card });
    return { ...idea, status: "card", cardId: card.id };
  });
  const title = `idea-${idea.number}`;
  return (
    <li className="note" style={{ "--note": colourOf(idea) } as CSSProperties}>
      <h3 id={title}>{idea.title}</h3>
      <p className="help">{idea.by === "coach" && "From the Coach, "}<Ago at={idea.createdAt} /></p>
      <Prose text={idea.body} />
      {idea.status === "card" && <p ref={outcome} tabIndex={-1}>You made it a card{card && <>: <Link to={urls.card(card.companyId, card.number)}>{card.title}</Link></>}.</p>}
      {idea.status === "passed" && <p ref={outcome} tabIndex={-1}>You passed on it{idea.reason ? <>: <q>{idea.reason}</q></> : "."}</p>}
      {passing && idea.status === "open" ? (
        <form
          className="fields"
          onSubmit={(event) => {
            event.preventDefault();
            act(async () => {
              const passed = await api.pass(idea.id, { reason: reason.trim() || undefined });
              setReason("");
              return passed;
            });
          }}
        >
          <label>
            Why not? You can leave this empty, but it helps {idea.by === "coach" ? "the Coach" : "Muse"} come up with better ones.
            <input value={reason} autoFocus autoComplete="off" onChange={(event) => setReason(event.target.value)} />
          </label>
          <Problem text={error} />
          <div className="buttons">
            <button className="ink" disabled={busy}>Pass</button>
            <button type="button" className="quiet" onClick={() => setPassing(false)}>Never mind</button>
          </div>
        </form>
      ) : (
        idea.status !== "card" && (
          <>
            <Problem text={error} />
            <div className="buttons">
              <button type="button" className={idea.status === "open" ? "ink" : "plain"} disabled={busy} aria-describedby={title} onClick={makeCard}>Make it a card{idea.status === "passed" && " after all"}</button>
              {idea.status === "open" && <button type="button" className="plain" disabled={busy} aria-describedby={title} onClick={() => setPassing(true)}>Pass</button>}
            </div>
          </>
        )
      )}
    </li>
  );
}
