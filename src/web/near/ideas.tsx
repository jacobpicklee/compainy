import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Idea } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { colourOf, openIdeas } from "../lib/room.ts";
import type { CompanyState } from "../lib/state.ts";
import { gist, teamOf } from "../lib/text.ts";
import type { Close } from "../office.tsx";
import { Ago, Problem, Prose, useAction, useDraft } from "../ui.tsx";
import { Near, Scroll } from "./near.tsx";

/** What Muse and the Coach came up with, for the owner to decide about. */
export function Ideas({ state, close }: Close) {
  const [label, setLabel] = useState<"new" | "decided">("new");
  /** The idea in the owner's hand. */
  const [held, setHeld] = useState<string | null>(null);
  const fresh = openIdeas(state);
  const decided = Object.values(state.ideas).filter(({ status }) => status !== "open").sort((a, b) => b.updatedAt - a.updatedAt);
  const ideas = label === "new" ? fresh : decided;
  const team = teamOf(Object.values(state.agents));
  const muse = team.find(({ role }) => role === "muse");
  const coach = team.find(({ role }) => role === "coach");

  // Back to the note, or to the board if the note now hangs under the other label.
  const last = useRef(held);
  useLayoutEffect(() => {
    if (!held && last.current) {
      const note = document.querySelector<HTMLElement>(`[data-idea="${CSS.escape(last.current)}"]`);
      (note ?? document.querySelector<HTMLElement>(".ideas .scroll"))?.focus();
    }
    last.current = held;
  }, [held]);

  return (
    <>
      <Near
        kind="cork ideas" label="Ideas board" close={close} split
        head={
          <>
            <h2>Ideas</h2>
            <button type="button" aria-pressed={label === "new"} onClick={() => setLabel("new")}>New {fresh.length}</button>
            <button type="button" aria-pressed={label === "decided"} onClick={() => setLabel("decided")}>Decided {decided.length}</button>
          </>
        }
        foot={
          <p>
            {muse ? <>{muse.name} pins up new ones every morning. <Link to={urls.person(muse.companyId, muse.id)} replace>Talk to {muse.name}</Link>.</>
              : <>A Muse pins up new ones every morning. Hire one at <Link to={urls.companySettings(state.company!.id)} replace>your computer</Link>.</>}
            {coach && <> {coach.name}, the Coach, may add one on Mondays.</>}
          </p>
        }
      >
        <Scroll key={label} label={label === "new" ? "New ideas" : "Decided ideas"}>
          {ideas.length > 0 ? <ul>{ideas.map((idea) => <li key={idea.id}><IdeaNote idea={idea} state={state} open={() => setHeld(idea.id)} /></li>)}</ul>
            : <p className="note">{label === "decided" ? "Ideas you've decided about will hang here." : decided.length > 0 ? "All done! You've decided about every idea." : "No ideas yet. The first ones will hang here."}</p>}
        </Scroll>
      </Near>
      {held && <OpenIdea idea={state.ideas[held]!} label={label} ideas={ideas} state={state} show={setHeld} close={() => setHeld(null)} />}
    </>
  );
}

const day = new Intl.DateTimeFormat(undefined, { weekday: "short", day: "numeric", month: "short" });
const DAY_MS = 86_400_000;

const colour = (idea: Idea) => ({ "--note": colourOf(idea) }) as CSSProperties;

function IdeaNote({ idea, state, open }: { idea: Idea; state: CompanyState; open(): void }) {
  const card = idea.cardId ? state.cards[idea.cardId] : undefined;
  const mark = idea.status === "card" ? `Card ${card?.number ?? ""}`.trim() : idea.status === "passed" && "Passed";
  const about = `idea-${idea.number}`;
  return (
    <button
      type="button" className={`note ${idea.status}`} data-idea={idea.id} aria-haspopup="dialog" aria-label={mark ? `${idea.title}. ${mark}` : idea.title} aria-describedby={about}
      style={{ ...colour(idea), "--tilt": `${(((idea.number * 37) % 5) - 2) * 0.6}deg` } as CSSProperties} onClick={open}
    >
      <strong>{idea.title}</strong>
      <span id={about}>{gist(idea)}</span>
      {mark ? <em>{mark}</em> : <small>{idea.by === "coach" ? "From the Coach" : Date.now() - idea.createdAt < DAY_MS ? <Ago at={idea.createdAt} /> : day.format(idea.createdAt)}</small>}
    </button>
  );
}

/** On top of the board, so putting it away leads back there. */
function OpenIdea({ idea, label, ideas, state, show, close }: {
  idea: Idea;
  label: "new" | "decided";
  /** Everything under the same label. */
  ideas: Idea[];
  state: CompanyState;
  show(id: string): void;
  close(): void;
}) {
  const action = useAction();
  const text = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => void (text.current!.scrollTop = 0), [idea.id]);
  const from = Object.values(state.agents).find(({ role }) => role === (idea.by ?? "muse"));

  // Decided just now, it's no longer under its label. It keeps its place until the owner moves on.
  const at = ideas.indexOf(idea);
  const before = at < 0 ? ideas.filter(({ number }) => number > idea.number).length : at;
  const others = ideas.filter((other) => other !== idea);
  /** Not while something is being sent. An old error goes away. */
  const go = (by: -1 | 0) => others.length > 0 && void action.run(async () => show(others.at((before + by) % others.length)!.id));
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.altKey || event.ctrlKey || event.metaKey || event.shiftKey) return;
      // There, the arrows move the cursor or scroll sideways.
      if ((event.target as Element).closest?.("input, pre, .table-scroll")) return;
      if (event.key === "ArrowLeft") go(-1);
      if (event.key === "ArrowRight") go(0);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  });

  return (
    <div style={colour(idea)}>
      <Near
        kind="idea" label={idea.title} close={close} back="Back to the board" split
        head={
          <>
            <h2 aria-live="polite">{idea.title}</h2>
            <p className="help">From {idea.by === "coach" ? (from ? `${from.name}, the Coach` : "the Coach") : (from?.name ?? "Muse")}, <Ago at={idea.createdAt} /></p>
          </>
        }
        foot={
          <>
            <Decide key={idea.id} idea={idea} state={state} action={action} />
            {others.length > 0 ? (
              <nav aria-label="Other ideas">
                <button type="button" disabled={action.busy} onClick={() => go(-1)} aria-label="Previous idea">&lt;</button>
                <span>{at < 0 ? `${others.length} left` : `${at + 1} of ${ideas.length}`}</span>
                <button type="button" disabled={action.busy} onClick={() => go(0)} aria-label="Next idea">&gt;</button>
              </nav>
            ) : at < 0 && label === "new" && <p className="help">That was the last one.</p>}
          </>
        }
      >
        <Scroll ref={text} label={idea.title}>
          {idea.summary && <p>{idea.summary}</p>}
          <Prose text={idea.body} />
        </Scroll>
      </Near>
    </div>
  );
}

function Decide({ idea, state, action: { busy, error, run } }: { idea: Idea; state: CompanyState; action: ReturnType<typeof useAction> }) {
  const { live } = useApp();
  const [reason, setReason] = useDraft(`pass:${idea.id}`);
  const [passing, setPassing] = useState(reason !== "");
  /** Whether what's there now came from a button here that is gone, so it gets the focus. */
  const pressed = useRef(false);
  const outcome = useRef<HTMLParagraphElement>(null);
  useEffect(() => {
    if (pressed.current) outcome.current?.focus();
    pressed.current = false;
  }, [idea.status]);
  const card = idea.cardId ? state.cards[idea.cardId] : undefined;
  const act = (work: () => Promise<Idea>) => {
    pressed.current = true;
    void run(async () => live.put({ type: "idea.updated", idea: await work() }));
  };
  const makeCard = () => act(async () => {
    const card = await api.makeCard(idea.id);
    live.put({ type: "card.updated", card });
    return { ...idea, status: "card", cardId: card.id };
  });
  const turn = (on: boolean) => {
    pressed.current = true;
    setPassing(on);
  };
  if (passing && idea.status === "open") {
    return (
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
          <input value={reason} autoFocus={pressed.current} autoComplete="off" onChange={(event) => setReason(event.target.value)} />
        </label>
        <Problem text={error} />
        <div className="buttons">
          <button className="ink" disabled={busy}>Pass</button>
          <button type="button" className="quiet" onClick={() => turn(false)}>Never mind</button>
        </div>
      </form>
    );
  }
  return (
    <div className="fields">
      {idea.status === "card" && <p ref={outcome} tabIndex={-1}>You made it a card{card && <>: <Link to={urls.card(card.companyId, card.number)}>{card.title}</Link></>}.</p>}
      {idea.status === "passed" && <p ref={outcome} tabIndex={-1}>You passed on it{idea.reason ? <>: <q>{idea.reason}</q></> : "."}</p>}
      <Problem text={error} />
      {idea.status !== "card" && (
        <div className="buttons">
          <button type="button" className={idea.status === "open" ? "ink" : "plain"} disabled={busy} onClick={makeCard}>Make it a card{idea.status === "passed" && " after all"}</button>
          {idea.status === "open" && <button type="button" className="plain" autoFocus={pressed.current} disabled={busy} onClick={() => turn(true)}>Pass</button>}
        </div>
      )}
    </div>
  );
}
