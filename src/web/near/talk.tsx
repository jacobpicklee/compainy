// Somebody from the team, standing right in front of you.
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Agent, Card } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { lastWords, openIdeas, visits } from "../lib/room.ts";
import { isOpen, shorten, type CompanyState } from "../lib/state.ts";
import { count, DOING, ROLE_NAMES } from "../lib/text.ts";
import type { Close } from "../office.tsx";
import { Ago, Problem, Prose, sendOnEnter, useAction, useDraft, Who } from "../ui.tsx";
import { CleaningUp } from "./cleaning.tsx";
import { MessageItem } from "./conversation.tsx";
import { UpClose } from "./face.tsx";
import { Near, PutBack, Scroll } from "./near.tsx";
import { Needs } from "./needs.tsx";

export function Talk({ agent, state, close }: Close & { agent: Agent }) {
  const about = visits(state)[agent.id] ?? [];
  const [skipped, setSkipped] = useState(0);
  const [aside, setAside] = useState(false);
  const card = aside ? undefined : about[skipped % about.length];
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
      <div className="words">
        <div className="head"><h2>{agent.name} <span>{role}</span></h2><PutBack close={close} /></div>
        <Scroll className="body" ref={words} label={`What ${agent.name} says`}>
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
                {agent.role === "pm" && <button type="button" className="quiet" onClick={() => setAside(true)}>Talk about something else</button>}
              </div>
            </>
          ) : (
            <Chat agent={agent} state={state} close={close} />
          )}
        </Scroll>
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
  const by = agent.role === "coach" ? "coach" : undefined;
  const ideas = agent.role === "muse" || by ? openIdeas(state).filter((idea) => idea.by === by).length : 0;
  const discusses = agent.role === "pm" || agent.role === "muse";
  return (
    <>
      <p>
        {activity.detail ?? DOING[activity.state]}{card && <>, for <Link to={urls.card(card.companyId, card.number)}>{card.title}</Link></>}.
        {state.company!.paused && activity.state === "idle" && " Work is paused."}
      </p>
      {/* The owner can't find the week in full anywhere else. */}
      {last && by && <div className="last"><Prose text={last.body} /><p className="help"><Ago at={last.createdAt} /></p></div>}
      {last && !discusses && !by && <p className="last"><q>{last.bubble ?? shorten(last.body)}</q> <span className="help">To <Who id={last.to} agents={state.agents} />, <Ago at={last.createdAt} /></span></p>}
      {ideas > 0 && <p><Link to={urls.thing(agent.companyId, "ideas")} replace>{count(ideas, by ? "open suggestion" : "open idea")}</Link> on the board.</p>}
      {discusses ? (
        <Discuss agent={agent} state={state} />
      ) : agent.role === "architect" ? (
        <Write agent={agent} state={state} first={card} close={close} />
      ) : agent.role === "janitor" ? (
        <CleaningUp agent={agent} state={state} />
      ) : (
        pm && <p className="help">If something should be different, tell <Link to={urls.person(pm.companyId, pm.id)} replace>{pm.name}</Link>. They pass it on.</p>
      )}
    </>
  );
}

/** How much of what was said before is in sight. */
const LATEST = 12;

/** Anything the owner wants to say to the PM, who can act on it, or to Muse, who may have an idea. */
function Discuss({ agent, state }: { agent: Agent; state: CompanyState }) {
  const { live } = useApp();
  const [text, setText] = useDraft(`tell:${agent.id}`);
  const { busy, error, run } = useAction();
  const said = Object.values(state.messages)
    // An answer may come from the server, when they can't give one.
    .filter((message) => message.cardId === null && [message, state.messages[message.replyTo ?? ""]].some((one) => one?.from === agent.id || one?.to === agent.id))
    .sort((a, b) => a.createdAt - b.createdAt).slice(-LATEST);
  const last = said.at(-1);
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last?.id]);
  return (
    <div className="conversation discuss">
      {last && <ol ref={list} tabIndex={0} aria-label="What was said" aria-live="polite">{said.map((message) => <MessageItem key={message.id} message={message} state={state} />)}</ol>}
      {last?.from === "user" && <p className="help">{agent.name} will answer you here.</p>}
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            live.put({ type: "message.updated", message: await api.tell(agent.companyId, { to: agent.id, body: text.trim() }) });
            setText("");
          });
        }}
      >
        <textarea aria-label={`Message to ${agent.name}`} placeholder={last ? undefined : agent.role === "muse" ? "What you'd like ideas for" : "Something you want, or a question about the work"} value={text} rows={2} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
        <Problem text={error} />
        <div className="buttons"><button className="ink" disabled={busy || !text.trim()}>{busy ? "Saying…" : "Say it"}</button></div>
      </form>
    </div>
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
