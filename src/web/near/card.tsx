// A card, as a sheet of paper with everything the team wrote about it.
import { useState } from "react";
import type { Card } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { COLUMN_NAMES, isUnmerged, needsOwner, type CompanyState } from "../lib/state.ts";
import { visitorFor } from "../lib/room.ts";
import { DOING, teamOf } from "../lib/text.ts";
import { Ago, Confirm, Problem, Prose, sendOnEnter, useAction, useDraft, Who } from "../ui.tsx";
import { Conversation } from "./conversation.tsx";
import { Near } from "./near.tsx";
import { Needs } from "./needs.tsx";
import { Pictures } from "./pictures.tsx";
import { CodeChanges, Doc, TaskItem, WorkLog } from "./work.tsx";

export function CardSheet({ card, state, close, back, done }: {
  card: Card; state: CompanyState; close(): void; back?: string;
  /** The owner has decided, so there's nothing more to see here. */
  done(): void;
}) {
  const { celebrate } = useApp();
  const tasks = Object.values(state.tasks).filter((task) => task.cardId === card.id).sort((a, b) => a.number - b.number);
  const messages = Object.values(state.messages).filter((message) => message.cardId === card.id).sort((a, b) => a.createdAt - b.createdAt);
  const turns = Object.values(state.turns).filter((turn) => turn.cardId === card.id).sort((a, b) => b.startedAt - a.startedAt);
  const busy = Object.values(state.agents).filter((agent) => agent.activity.cardId === card.id && agent.activity.state !== "idle");
  const reviewing = card.column === "approval";
  const passed = tasks.filter((task) => task.status === "merged").length;
  const pictures = tasks.flatMap((task) => (task.status === "merged" ? (task.pictures ?? []) : []));
  const asks = needsOwner(card) && card.needsYou!.reason !== "approval";
  const question = card.needsYou?.messageId ? state.messages[card.needsYou.messageId] : undefined;

  return (
    <Near
      kind="sheet" label={card.title} close={close} back={back}
      head={
        <>
          <p className="help">Card {card.number}, {COLUMN_NAMES[card.column].toLowerCase().replace("qa", "QA").replace("pm", "PM")}</p>
          <h2>{card.title}</h2>
        </>
      }
    >
      {busy.map((agent) => <p key={agent.id} className="now"><Who id={agent.id} agents={state.agents} />: {agent.activity.detail ?? DOING[agent.activity.state]}</p>)}
      {card.body.trim() ? <div className="want"><Prose text={card.body} /></div> : <p className="help">It only has a title.</p>}
      {asks && (
        <div className="question">
          {question && <p className="help"><Who id={visitorFor(card, state)?.id ?? question.from} agents={state.agents} /> asked <Ago at={question.createdAt} /></p>}
          <Needs card={card} state={state} />
        </div>
      )}
      {card.column === "deploying" && !asks && <p className="now">You approved it, and it's going live now.</p>}
      {card.report && <><h3>The report</h3><Prose text={card.report} /></>}
      {reviewing && pictures.length > 0 && <><h3>What it looks like</h3><Pictures pictures={pictures} /></>}
      {card.security && <><h3>Security</h3><Prose text={card.security} /></>}
      {reviewing && !card.security && teamOf(Object.values(state.agents)).some(({ role }) => role === "infosec") && (
        <p className="note-line">Security wasn't checked. That's normal for a card that only changes Markdown.</p>
      )}
      {reviewing && needsOwner(card) && (
        <>
          {!card.report && <p className="note-line">{card.needsYou!.text}</p>}
          <Stamps card={card} deploys={Boolean(state.company?.settings.deployCommand)} approved={() => { done(); celebrate(); }} sentBack={done} />
        </>
      )}

      <div className="folders">
        {card.requirements && <Doc title="Requirements" closed={tasks.length > 0}><Prose text={card.requirements} /></Doc>}
        {card.mockup && <Doc title="Mock-up" closed={tasks.length > 0}><Prose text={card.mockup.text} /><Pictures pictures={card.mockup.pictures} /></Doc>}
        {card.reproduction && <Doc title="Reproducing the bug" closed={tasks.length > 0}><Prose text={card.reproduction} /></Doc>}
        {card.design && <Doc title="Design" closed={reviewing || !isUnmerged(card)}><Prose text={card.design} /></Doc>}
        {tasks.length > 0 && (
          <Doc title="Tasks" closed={!isUnmerged(card)} note={`${passed} of ${tasks.length} passed`}>
            <ol className="tasks">{tasks.map((task) => <TaskItem key={task.id} task={task} tasks={tasks} state={state} turns={turns} />)}</ol>
          </Doc>
        )}
        {/* A new one when the owner's turn comes, so that it opens by itself. */}
        {card.branch && <CodeChanges key={String(reviewing)} card={card} version={passed} />}
        {turns.length > 0 && <WorkLog card={card} turns={turns} tasks={tasks} state={state} />}
      </div>
      <Conversation card={card} messages={messages} state={state} />
      {isUnmerged(card) && <CancelButton card={card} branch={state.company?.defaultBranch} />}
    </Near>
  );
}

function Stamps({ card, deploys, approved, sentBack }: { card: Card; /** Approving also puts it live. */ deploys: boolean; approved(): void; sentBack(): void }) {
  const { live } = useApp();
  const [text, setText] = useDraft(`changes:${card.id}`);
  const [asking, setAsking] = useState(text !== "");
  const { busy, error, run } = useAction();
  if (asking)
    return (
      <form
        className="fields"
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            live.put({ type: "card.updated", card: await api.requestChanges(card.id, { body: text.trim() }) });
            setText("");
            sentBack();
          });
        }}
      >
        <label>
          What should change?
          <textarea value={text} rows={4} required autoFocus onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
        </label>
        <p className="help">The Architect plans the changes. Finished work stays.</p>
        <Problem text={error} />
        <div className="buttons">
          <button className="ink" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send it back"}</button>
          <button type="button" className="quiet" onClick={() => setAsking(false)}>Never mind</button>
        </div>
      </form>
    );
  return (
    <>
      <div className="stamps">
        <button
          type="button" className="stamp yes" disabled={busy}
          onClick={() => run(async () => {
            live.put({ type: "card.updated", card: await api.approve(card.id) });
            approved();
          })}
        >
          {busy ? "Merging…" : deploys ? "Approve and deploy" : "Approve"}
        </button>
        <button type="button" className="stamp no" disabled={busy} onClick={() => setAsking(true)}>Ask for changes</button>
      </div>
      <Problem text={error} />
    </>
  );
}

function CancelButton({ card, branch }: { card: Card; branch: string | undefined }) {
  const { live } = useApp();
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="quiet danger" onClick={() => setAsking(true)}>Cancel card</button>
      <Confirm
        open={asking}
        title="Cancel this card?"
        yes={busy ? "Cancelling…" : "Cancel the card"}
        no="Keep it"
        busy={busy}
        error={error}
        onClose={() => setAsking(false)}
        onYes={() =>
          run(async () => {
            live.put({ type: "card.updated", card: await api.cancel(card.id) });
            setAsking(false);
          })
        }
      >
        <p>The team stops working on it and its branch is deleted. {branch ? <code>{branch}</code> : "Your own branch"} isn't touched. This can't be undone.</p>
      </Confirm>
    </>
  );
}
