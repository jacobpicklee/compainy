// What a card wants from the owner, and how they give it.
import type { Card } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { Link, urls } from "../lib/router.tsx";
import { isHeld, visitorFor } from "../lib/room.ts";
import type { CompanyState } from "../lib/state.ts";
import { Problem, Prose, sendOnEnter, useAction, useDraft } from "../ui.tsx";
import { Pictures } from "./pictures.tsx";

/** A question to answer, or something that went wrong. Approving has its own stamps. */
export function Needs({ card, state, done }: { card: Card; state: CompanyState; done?: () => void }) {
  const { text, messageId, reason } = card.needsYou!;
  if (messageId) {
    const { body = text, pictures = [] } = state.messages[messageId] ?? {};
    return <><Prose text={body} /><Pictures pictures={pictures} /><Answer key={messageId} card={card} messageId={messageId} mockup={pictures.length > 0} state={state} done={done} /></>;
  }
  if (reason === "approval") return <p>{text}</p>;
  if (isHeld(card)) return <><p>{text}</p><div className="buttons"><Link to={urls.companySettings(card.companyId)} className="plain">Open your computer</Link></div></>;
  return <><p>{text}</p><Retry card={card} done={done} /></>;
}

function Answer({ card, messageId, mockup, state, done }: { card: Card; messageId: string; /** They can just agree. */ mockup: boolean; state: CompanyState; done?: () => void }) {
  const { live } = useApp();
  const [text, setText] = useDraft(`answer:${messageId}`);
  const { busy, error, run } = useAction();
  const to = visitorFor(card, state);
  const answer = (body: string) =>
    run(async () => {
      if (!to) return;
      live.put({ type: "message.updated", message: await api.sendMessage(card.id, { to: to.id, body, replyTo: messageId }) });
      setText("");
      done?.();
    });
  return (
    <form
      className="fields"
      onSubmit={(event) => {
        event.preventDefault();
        void answer(text.trim());
      }}
    >
      <label>
        Your answer
        <textarea value={text} rows={3} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
      </label>
      <Problem text={error} />
      <div className="buttons">
        {mockup && <button type="button" className="ink" disabled={busy} onClick={() => answer("Looks good.")}>Looks good</button>}
        <button className={mockup ? "plain" : "ink"} disabled={busy || !text.trim()}>{busy ? "Sending…" : "Answer"}</button>
      </div>
    </form>
  );
}

function Retry({ card, done }: { card: Card; done?: () => void }) {
  const { live } = useApp();
  const { busy, error, run } = useAction();
  return (
    <>
      <Problem text={error} />
      <div className="buttons">
        <button
          type="button" className="ink" disabled={busy}
          onClick={() => run(async () => {
            live.put({ type: "card.updated", card: await api.retry(card.id) });
            done?.();
          })}
        >
          {busy ? "Starting…" : "Try again"}
        </button>
      </div>
    </>
  );
}
