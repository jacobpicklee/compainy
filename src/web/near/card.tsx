// A card, as a sheet of paper with everything the team wrote about it.
import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Card } from "../../shared/types.ts";
import { openFindings } from "../../shared/verdicts.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { firstTab, pending } from "../lib/checks.ts";
import { COLUMN_NAMES, isMerging, isUnmerged, needsOwner, type CompanyState } from "../lib/state.ts";
import { isHeld, visitorFor } from "../lib/room.ts";
import { count, DOING } from "../lib/text.ts";
import { Ago, Confirm, Problem, Prose, sendOnEnter, useAction, useDraft, Who } from "../ui.tsx";
import { Checks } from "./checks.tsx";
import { Conversation } from "./conversation.tsx";
import { Near } from "./near.tsx";
import { Needs } from "./needs.tsx";
import { Pictures } from "./pictures.tsx";
import { CodeChanges, TaskItem, WorkLog } from "./work.tsx";

/** One of the pages that a card is sorted into. */
interface Tab {
  id: "needs" | "report" | "request" | "mockup" | "checks" | "design" | "tasks" | "code" | "log" | "talk";
  name: string;
  note?: string | number;
  /** The name and the note, for a screen reader. */
  label?: string;
  body: ReactNode;
}

export function CardSheet({ card, state, close, back, done }: {
  card: Card; state: CompanyState; close(): void; back?: string;
  /** The owner has decided, so there's nothing more to see here. */
  done(): void;
}) {
  const { celebrate } = useApp();
  /** All of it. Old cards have several tasks instead, and one that started again has both. */
  const work = state.tasks[card.id];
  const tasks = Object.values(state.tasks).filter(({ id, cardId }) => cardId === card.id && id !== card.id).sort((a, b) => a.number - b.number);
  const messages = Object.values(state.messages).filter((message) => message.cardId === card.id).sort((a, b) => a.createdAt - b.createdAt);
  const turns = Object.values(state.turns).filter((turn) => turn.cardId === card.id).sort((a, b) => b.startedAt - a.startedAt);
  const reviewing = card.column === "approval";
  const passed = tasks.filter((task) => task.status === "merged").length;
  const pictures = work ? work.pictures : reviewing ? tasks.flatMap((task) => (task.status === "merged" ? (task.pictures ?? []) : [])) : [];
  const merging = isMerging(card);
  // Until the card is finished, its own report is missing, or from the last time it was.
  const handedIn = work && work.status !== "merged" && !(merging && card.report) ? work.summary : null;
  const report = handedIn ?? card.report;
  const unsettled = openFindings(work?.verdicts ?? []).length;
  const asks = needsOwner(card) && card.needsYou!.reason !== "approval";
  const question = card.needsYou?.messageId ? state.messages[card.needsYou.messageId] : undefined;
  const asker = asks && card.needsYou!.messageId ? (visitorFor(card, state)?.id ?? question?.from ?? "system") : null;
  const held = isHeld(card);

  const all: (Tab | false)[] = [
    asks && {
      id: "needs", name: asker ? "Question" : held ? "On hold" : "Problem",
      body: (
        <>
          {question && asker && <p className="help"><Who id={asker} agents={state.agents} /> asked <Ago at={question.createdAt} /></p>}
          <Needs card={card} state={state} />
        </>
      ),
    },
    (reviewing || Boolean(report || card.security)) && {
      id: "report", name: "Report",
      body: (
        <>
          {work && handedIn && (
            <p className="help">
              <Who id={work.assigneeId} agents={state.agents} start /> handed this in{merging ? "" : card.column === "qa" ? ", and it's being checked" : card.column === "cancelled" ? " before the card was cancelled" : ". It went back to them, so this can still change"}.
            </p>
          )}
          {report ? <Prose text={report} /> : reviewing && needsOwner(card) && !asks && <p>{card.needsYou!.text}</p>}
          {pictures && pictures.length > 0 && <><h3>What it looks like</h3><Pictures pictures={pictures} /></>}
          {card.security && <><h3>Security</h3><Prose text={card.security} /></>}
        </>
      ),
    },
    {
      id: "request", name: "Request",
      body: (
        <>
          <h3>What you asked for</h3>
          {card.body.trim() ? <Prose text={card.body} /> : <p className="help">It only has a title.</p>}
          {card.requirements && <><h3>From the Project Manager</h3><Prose text={card.requirements} /></>}
          {card.reproduction && <><h3>Reproducing the bug</h3><Prose text={card.reproduction} /></>}
        </>
      ),
    },
    Boolean(card.mockup) && { id: "mockup", name: "Mock-up", body: <><Prose text={card.mockup!.text} /><Pictures pictures={card.mockup!.pictures} /></> },
    work !== undefined && {
      id: "checks", name: "Checks", note: unsettled || undefined, label: unsettled ? `Checks, ${count(unsettled, "thing")} still open` : undefined,
      body: <Checks card={card} work={work} state={state} />,
    },
    Boolean(card.design) && { id: "design", name: "Design", body: <Prose text={card.design!} /> },
    tasks.length > 0 && {
      id: "tasks", name: "Tasks", note: `${passed}/${tasks.length}`, label: `Tasks, ${passed} of ${tasks.length} passed`,
      body: <ol className="tasks">{tasks.map((task) => <TaskItem key={task.id} task={task} tasks={tasks} state={state} turns={turns} />)}</ol>,
    },
    Boolean(card.branch) && { id: "code", name: "Code", body: <CodeChanges card={card} version={`${card.updatedAt}`} /> },
    turns.length > 0 && { id: "log", name: "Log", body: <WorkLog card={card} turns={turns} tasks={tasks} state={state} /> },
    { id: "talk", name: "Talk", note: messages.length || undefined, label: `Talk, ${count(messages.length, "message")}`, body: <Conversation card={card} messages={messages} state={state} /> },
  ];
  const tabs = all.filter((tab) => tab !== false);
  const has = (id: Tab["id"]) => tabs.some((tab) => tab.id === id);
  const first = firstTab(card, { asks, report: has("report"), work });
  // Stays where the owner is when the card changes, unless that's gone, such as a question they just answered.
  const [open, setOpen] = useState<Tab["id"]>(first);
  if (!has(open)) setOpen(first);
  useEffect(() => {
    document.getElementById(`tab-${open}`)?.scrollIntoView({ block: "nearest", inline: "center" });
    // What had the focus went away with its tab.
    if (document.activeElement === document.body) document.getElementById(`page-${open}`)?.focus({ preventScroll: true, focusVisible: false });
  }, [open]);

  const rest = (
    <>
      {asks && open !== "needs" && (
        <>
          <p>{asker ? <><Who id={asker} agents={state.agents} /> has a question for you.</> : held ? "This card is on hold." : "Something went wrong."}</p>
          <button type="button" className="ink" onClick={() => setOpen("needs")}>{asker ? "Answer" : "Take a look"}</button>
        </>
      )}
      {isUnmerged(card) && <CancelButton card={card} branch={state.company?.defaultBranch} />}
    </>
  );
  return (
    <Near
      kind="sheet" label={card.title} close={close} back={back} split
      head={
        <>
          <p className="help" role="status">
            Card {card.number}, {card.fixingDeploy && "merged but not live yet, "}{reviewing && !asks ? "waiting for your approval" : merging && !asks ? "ready to be merged" : COLUMN_NAMES[card.column].toLowerCase().replace("qa", "QA").replace("pm", "PM")}
            {asks && (asker ? ", waiting for your answer" : held ? ", on hold" : ", something went wrong")}
          </p>
          <h2>{card.title}</h2>
          <Busy card={card} state={state} />
        </>
      }
      foot={
        reviewing && needsOwner(card) ? (
          <Stamps card={card} deploys={Boolean(state.company?.settings.deployCommand)} approved={(after) => {
            // Not merged yet, so the sheet stays and says what is still to come.
            if (isMerging(after)) return document.getElementById(`page-${open}`)?.focus({ preventScroll: true, focusVisible: false });
            done();
            celebrate();
          }} sentBack={done}>{rest}</Stamps>
        ) : (isUnmerged(card) || (asks && open !== "needs")) && <div className="stamps">{rest}</div>
      }
    >
      <Tabs tabs={tabs} open={open} onOpen={setOpen} />
      {tabs.map((tab) => <Page key={tab.id} id={tab.id} open={tab.id === open}>{tab.body}</Page>)}
    </Near>
  );
}

/** One line in most cases, so that nothing below it moves when somebody starts or stops. */
function Busy({ card, state }: { card: Card; state: CompanyState }) {
  const busy = Object.values(state.agents).filter(({ activity }) => activity.cardId === card.id && activity.state !== "idle");
  if (busy.length > 0)
    return (
      <div className="now">
        {busy.map(({ id, activity }) => {
          const doing = activity.detail ?? DOING[activity.state];
          return <p key={id} title={doing}><Who id={id} agents={state.agents} />: {doing}</p>;
        })}
      </div>
    );
  const text = pending(card, state);
  // Whole, however long the other cards' titles are.
  return text && <div className="now whole"><p>{text}</p></div>;
}

function Tabs({ tabs, open, onOpen }: { tabs: Tab[]; open: Tab["id"]; onOpen(id: Tab["id"]): void }) {
  return (
    <div
      className="tabs" role="tablist" aria-label="Parts of this card"
      onKeyDown={(event) => {
        const at = tabs.findIndex(({ id }) => id === open);
        const to = { ArrowLeft: at - 1, ArrowRight: at + 1, Home: 0, End: -1 }[event.key];
        if (to === undefined) return;
        event.preventDefault();
        const { id } = tabs.at(to % tabs.length)!;
        onOpen(id);
        document.getElementById(`tab-${id}`)!.focus();
      }}
    >
      {tabs.map(({ id, name, note, label }) => (
        <button
          key={id} type="button" role="tab" id={`tab-${id}`} aria-label={label} aria-selected={id === open} aria-controls={id === open ? `page-${id}` : undefined}
          tabIndex={id === open ? 0 : -1} data-needs={id === "needs" || undefined} onClick={() => onOpen(id)}
        >
          {name}{note !== undefined && ` ${note}`}
        </button>
      ))}
    </div>
  );
}

/** Made when it's first opened, then kept, so that its place and what was unfolded stay. */
function Page({ id, open, children }: { id: Tab["id"]; open: boolean; children: ReactNode }) {
  const seen = useRef(false);
  seen.current ||= open;
  return seen.current && <div className="scroll" id={`page-${id}`} role="tabpanel" aria-labelledby={`tab-${id}`} tabIndex={0} hidden={!open}>{children}</div>;
}

function Stamps({ card, deploys, approved, sentBack, children }: { card: Card; /** Approving also puts it live. */ deploys: boolean; approved(after: Card): void; sentBack(): void; /** What else is in the row. */ children: ReactNode }) {
  const { live } = useApp();
  const [text, setText] = useDraft(`changes:${card.id}`);
  const [asking, setAsking] = useState(text !== "");
  const { busy, error, run } = useAction();
  if (asking)
    return (
      <form
        className="fields changes"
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
          <textarea value={text} rows={3} required autoFocus onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
        </label>
        <Problem text={error} />
        <div className="buttons">
          <button className="ink" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send it back"}</button>
          <button type="button" className="quiet" onClick={() => setAsking(false)}>Never mind</button>
          <p className="help">The developer makes the changes. Then everybody checks the whole card again.</p>
        </div>
      </form>
    );
  return (
    <>
      <Problem text={error} />
      <div className="stamps">
        <button
          type="button" className="stamp yes" disabled={busy}
          onClick={() => run(async () => {
            const after = await api.approve(card.id);
            live.put({ type: "card.updated", card: after });
            approved(after);
          })}
        >
          {busy ? "Merging…" : deploys ? "Approve and deploy" : "Approve"}
        </button>
        <button type="button" className="stamp no" disabled={busy} onClick={() => setAsking(true)}>Ask for changes</button>
        {children}
      </div>
    </>
  );
}

function CancelButton({ card, branch }: { card: Card; branch: string | undefined }) {
  const { live } = useApp();
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();
  const fixing = card.fixingDeploy === true;
  return (
    <>
      <button type="button" className="quiet danger" onClick={() => setAsking(true)}>{fixing ? "Stop the fix" : "Cancel card"}</button>
      <Confirm
        open={asking}
        title={fixing ? "Stop the fix?" : "Cancel this card?"}
        yes={fixing ? (busy ? "Stopping…" : "Stop the fix") : busy ? "Cancelling…" : "Cancel the card"}
        no={fixing ? "Keep going" : "Keep it"}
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
        {fixing ? <p>The team stops working on it and what they did for the fix is deleted. The card itself is already merged, so it stays, but isn't live. This can't be undone.</p> : <p>The team stops working on it and its branch is deleted. {branch ? <code>{branch}</code> : "Your own branch"} isn't touched. This can't be undone.</p>}
      </Confirm>
    </>
  );
}
