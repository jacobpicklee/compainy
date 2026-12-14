import { useState } from "react";
import type { Card, Message } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import type { CompanyState } from "../lib/state.ts";
import { ROLE_NAMES } from "../lib/text.ts";
import { Ago, Problem, Prose, sendOnEnter, useAction, useDraft, Who } from "../ui.tsx";
import { Pictures } from "./pictures.tsx";

const LATEST = 6;

/** What was said about a card, the latest at the bottom, next to where you write. */
export function Conversation({ card, messages, state }: { card: Card; messages: Message[]; state: CompanyState }) {
  const [all, setAll] = useState(false);
  const shown = all ? messages : messages.slice(-LATEST);
  return (
    <section className="conversation" aria-labelledby="conversation">
      <h3 id="conversation">What was said</h3>
      {messages.length > shown.length && <button type="button" className="quiet" onClick={() => setAll(true)}>Show all {messages.length} messages</button>}
      {messages.length === 0 ? (
        <p className="help">Nobody has said anything about this card yet.</p>
      ) : (
        <ol>{shown.map((message) => <MessageItem key={message.id} message={message} state={state} />)}</ol>
      )}
      <Composer card={card} state={state} />
    </section>
  );
}

const LONG = 600;

export function MessageItem({ message, state }: { message: Message; state: CompanyState }) {
  const long = message.body.length > LONG;
  const [all, setAll] = useState(false);
  const task = message.taskId ? state.tasks[message.taskId] : undefined;
  return (
    <li className={message.from === "user" ? "mine" : undefined}>
      <p className="message-head">
        <Who id={message.from} agents={state.agents} start /> to <Who id={message.to} agents={state.agents} />
        {task && <span>task {task.number}</span>}
        <Ago at={message.createdAt} />
      </p>
      <div className={long && !all ? "clamp" : undefined}><Prose text={message.body} /></div>
      {long && <button type="button" className="quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all of it"}</button>}
      <Pictures pictures={message.pictures} />
      {message.kind === "question" && message.answeredAt === null && <p className="help">No answer yet</p>}
    </li>
  );
}

function Composer({ card, state }: { card: Card; state: CompanyState }) {
  const { live } = useApp();
  const people = (["pm", "architect"] as const).flatMap((role) => Object.values(state.agents).filter((agent) => agent.role === role));
  const [to, setTo] = useState<string | null>(null);
  const [text, setText] = useDraft(`message:${card.id}`);
  const { busy, error, run } = useAction();
  const person = people.find((agent) => agent.id === to) ?? people[0];
  if (!person) return null;
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          live.put({ type: "message.updated", message: await api.sendMessage(card.id, { to: person.id, body: text.trim() }) });
          setText("");
        });
      }}
    >
      <fieldset className="pick">
        <legend>Write to</legend>
        {people.map((agent) => (
          <label key={agent.id} className="check">
            <input type="radio" name="to" checked={agent.id === person.id} onChange={() => setTo(agent.id)} />
            <span>{agent.name}, {ROLE_NAMES[agent.role]}</span>
          </label>
        ))}
      </fieldset>
      <textarea aria-label={`Message to ${person.name}`} value={text} rows={3} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
      <Problem text={error} />
      <div className="buttons"><button className="ink" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</button></div>
    </form>
  );
}
