// Somebody from the team, standing right in front of you.
import { useEffect, useRef, useState } from "react";
import type { Agent, Card } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { lastWords, visits } from "../lib/room.ts";
import { isOpen, shorten } from "../lib/state.ts";
import { DOING, ROLE_NAMES } from "../lib/text.ts";
import type { Close } from "../office.tsx";
import { Ago, Problem, sendOnEnter, useAction, useDraft, Who } from "../ui.tsx";
import { UpClose } from "./face.tsx";
import { Near, PutBack } from "./near.tsx";
import { Needs } from "./needs.tsx";

export function Talk({ agent, state, close }: Close & { agent: Agent }) {
  const about = visits(state)[agent.id] ?? [];
  const [skipped, setSkipped] = useState(0);
  const card = about[skipped % about.length];
  const role = ROLE_NAMES[agent.role];
  // They came with several things, so stay until the last one is dealt with.
  const words = useRef<HTMLDivElement>(null);
  const before = useRef(card?.id);
  useEffect(() => {
    if (before.current && before.current !== card?.id) words.current?.focus();
    before.current = card?.id;
  }, [card?.id]);
  return (
    <Near kind="talk" label={`Talking to ${agent.name}`} close={close} talking>
      <div className="talker"><UpClose agent={agent} /></div>
      <div className="words" ref={words} tabIndex={-1}>
        <PutBack close={close} />
        <h2>{agent.name} <span>{role}</span></h2>
        {card ? (
          <>
            <p className="help">
              About <Link to={urls.card(card.companyId, card.number)}>{card.title}</Link>
              {about.length > 1 && `, ${(skipped % about.length) + 1} of ${about.length}`}
            </p>
            <Needs key={card.id} card={card} state={state} done={about.length === 1 ? close : undefined} />
            <div className="buttons">
              {card.needsYou!.reason === "approval" && <Link to={urls.card(card.companyId, card.number)} className="ink">Let me see</Link>}
              {about.length > 1 && <button type="button" className="quiet" onClick={() => setSkipped(skipped + 1)}>What else?</button>}
            </div>
          </>
        ) : (
          <Chat agent={agent} state={state} close={close} />
        )}
      </div>
    </Near>
  );
}

/** Nothing to decide: what they are up to, and a word with them if they take any. */
function Chat({ agent, state, close }: Close & { agent: Agent }) {
  const { activity } = agent;
  const card = activity.cardId ? state.cards[activity.cardId] : undefined;
  const last = lastWords(agent.id, state.messages);
  const pm = Object.values(state.agents).find(({ role }) => role === "pm");
  const listens = agent.role === "pm" || agent.role === "architect";
  return (
    <>
      <p>
        {activity.detail ?? DOING[activity.state]}{card && <>, for <Link to={urls.card(card.companyId, card.number)}>{card.title}</Link></>}.
        {state.company!.paused && activity.state === "idle" && " Work is paused."}
      </p>
      {last && <p className="last"><q>{last.bubble ?? shorten(last.body)}</q> <span className="help">To <Who id={last.to} agents={state.agents} />, <Ago at={last.createdAt} /></span></p>}
      {listens ? (
        <Write agent={agent} state={state} first={card} close={close} />
      ) : (
        pm && <p className="help">If something should be different, tell <Link to={urls.person(pm.companyId, pm.id)} replace>{pm.name}</Link>. They pass it on.</p>
      )}
    </>
  );
}

function Write({ agent, state, first, close }: Close & { agent: Agent; first: Card | undefined }) {
  const { live } = useApp();
  // Finished cards can be talked about too, but come last.
  const cards = Object.values(state.cards).filter(({ column }) => column !== "cancelled").sort((a, b) => Number(isOpen(b)) - Number(isOpen(a)) || b.updatedAt - a.updatedAt);
  const [cardId, setCardId] = useState(first?.id ?? cards[0]?.id);
  const [text, setText] = useDraft(`talk:${agent.id}`);
  const { busy, error, run } = useAction();
  const card = cards.find(({ id }) => id === cardId) ?? cards[0];
  if (!card) return <p>There's no card to talk about. <Link to={urls.thing(agent.companyId, "board")} replace>Pin one to the board</Link> first.</p>;
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          live.put({ type: "message.updated", message: await api.sendMessage(card.id, { to: agent.id, body: text.trim() }) });
          setText("");
          close();
        });
      }}
    >
      <label>
        Say something about
        <select value={card.id} onChange={(event) => setCardId(event.target.value)}>{cards.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}</select>
      </label>
      <textarea aria-label={`Message to ${agent.name}`} value={text} rows={2} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
      <Problem text={error} />
      <div className="buttons"><button className="ink" disabled={busy || !text.trim()}>{busy ? "Saying…" : "Say it"}</button></div>
    </form>
  );
}
