import { useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Card, Column } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { cardsIn, colourOf } from "../lib/room.ts";
import { BOARD, COLUMN_NAMES, isMerging, needsOwner, waitingFor, type CompanyState } from "../lib/state.ts";
import { count, teamOf } from "../lib/text.ts";
import type { Close } from "../office.tsx";
import { Problem, sendOnEnter, TASK_STATUS, useAction, useDraft } from "../ui.tsx";
import { Portrait } from "./face.tsx";
import { Near, Scroll } from "./near.tsx";

const DONE_SHOWN = 6;
/** The card that was taken off the board last, to find the place back. */
let lastCard: string | null = null;

export function Board({ state, close }: Close) {
  const { company, cards } = state;
  const [showCancelled, setShowCancelled] = useState(false);
  const cancelled = cardsIn(state, "cancelled").length;
  const columns = [...BOARD, ...(showCancelled ? (["cancelled"] as const) : [])].flatMap((column) =>
    column === "done" && cardsIn(state, "deploying").length ? (["deploying", column] as const) : [column],
  );
  const lanes = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const last = lastCard && lanes.current!.querySelector<HTMLElement>(`[data-card="${CSS.escape(lastCard)}"]`);
    lastCard = null;
    if (last) last.focus({ preventScroll: true });
    (last || lanes.current!.querySelector("[data-asking]"))?.scrollIntoView({ block: "nearest", inline: "center" });
  }, []);
  // Its column comes last, which is out of sight on a phone.
  useLayoutEffect(() => {
    if (showCancelled) lanes.current!.scrollLeft = lanes.current!.scrollWidth;
  }, [showCancelled]);
  return (
    <Near
      kind="cork" label="Task board" close={close} split
      head={<h2>Task board</h2>}
      foot={cancelled > 0 && (
        <button type="button" className="quiet" aria-pressed={showCancelled} onClick={() => setShowCancelled(!showCancelled)}>
          {showCancelled ? "Hide cancelled cards" : `Show ${count(cancelled, "cancelled card")}`}
        </button>
      )}
    >
      <Scroll ref={lanes} className="lanes" label="Task board, scroll sideways for more">
        {columns.map((column) => (
          <Lane key={column} column={column} cards={cardsIn(state, column)} state={state}>
            {column === "inbox" && <NewCard companyId={company!.id} isFirst={Object.keys(cards).length === 0} />}
          </Lane>
        ))}
      </Scroll>
    </Near>
  );
}

function Lane({ column, cards, state, children }: { column: Column; cards: Card[]; state: CompanyState; children?: React.ReactNode }) {
  const [all, setAll] = useState(false);
  const shown = (column === "done" || column === "cancelled") && !all ? cards.slice(0, DONE_SHOWN) : cards;
  return (
    <section aria-labelledby={`lane-${column}`}>
      <h2 id={`lane-${column}`}>{COLUMN_NAMES[column]}</h2>
      {children}
      {shown.map((card) => <CardNote key={card.id} card={card} state={state} />)}
      {cards.length > shown.length && <button type="button" className="quiet" onClick={() => setAll(true)}>Show all {cards.length}</button>}
    </section>
  );
}

function CardNote({ card, state }: { card: Card; state: CompanyState }) {
  const needs = needsOwner(card);
  const waits = waitingFor(card, state);
  const agents = Object.values(state.agents).filter(({ activity }) => activity.cardId === card.id);
  // Only an old card has several. Otherwise the column says it all.
  const live = Object.values(state.tasks).filter(({ id, cardId, status }) => cardId === card.id && id !== card.id && status !== "cancelled").sort((a, b) => a.number - b.number);
  const passed = live.filter(({ status }) => status === "merged").length;
  return (
    <Link
      to={urls.card(card.companyId, card.number)} className="note" data-card={card.id} data-asking={needs || undefined}
      style={{ "--note": colourOf(card), "--tilt": `${((card.number * 37) % 5) - 2}deg` } as CSSProperties} onClick={() => void (lastCard = card.id)}
    >
      {card.title}
      {needs && <b>Waiting for you</b>}
      {!needs && waits.length > 0 && <span className="later">Waits for {waits.length > 1 ? "cards" : "card"} {new Intl.ListFormat("en").format(waits.map(({ number }) => `${number}`))}</span>}
      {!needs && isMerging(card) && <span className="later">Ready to be merged</span>}
      {live.length > 0 && (
        <span className="pips" role="img" aria-label={`${passed} of ${count(live.length, "task")} passed`}>
          {live.map((task) => <i key={task.id} className={task.status} title={`${task.title}: ${TASK_STATUS[task.status]}`} />)}
        </span>
      )}
      {teamOf(agents).map((agent) => <span key={agent.id} className="on-it"><Portrait agent={agent} />{agent.name}</span>)}
    </Link>
  );
}

function NewCard({ companyId, isFirst }: { companyId: string; isFirst: boolean }) {
  const { live } = useApp();
  const [title, setTitle] = useDraft(`new-card-title:${companyId}`);
  const [body, setBody] = useDraft(`new-card-body:${companyId}`);
  const [open, setOpen] = useState(isFirst || title !== "" || body !== "");
  const { busy, error, run } = useAction();

  if (!open) return <button type="button" className="note blank" onClick={() => setOpen(true)}>+<br />New card</button>;
  return (
    <form
      className="note writing"
      aria-label="New card"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          live.put({ type: "card.updated", card: await api.createCard(companyId, { title: title.trim(), body: body.trim() }) });
          setTitle("");
          setBody("");
          setOpen(false);
        });
      }}
    >
      {isFirst && <p>Your first card! Say what you want in your own words. The team takes it from there.</p>}
      <label>
        What do you want?
        <input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} autoComplete="off" autoFocus={!isFirst} />
      </label>
      <label>
        Anything to know?
        <textarea value={body} rows={4} onChange={(event) => setBody(event.target.value)} onKeyDown={sendOnEnter} />
      </label>
      <Problem text={error} />
      <div className="buttons">
        <button className="ink" disabled={busy}>{busy ? "Pinning…" : "Pin it up"}</button>
        {!isFirst && <button type="button" className="quiet" onClick={() => setOpen(false)}>Close</button>}
      </div>
    </form>
  );
}
