import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";
import type { Card, CardDiff, Column, Message, Task, Turn } from "../shared/types.ts";
import { Flag, Missing, PageTitle, useApp } from "./app.tsx";
import { api } from "./lib/api.ts";
import { parseDiff, type DiffFile } from "./lib/diff.ts";
import { Link, urls } from "./lib/router.tsx";
import { COLUMN_NAMES, isOpen, type CompanyState } from "./lib/state.ts";
import { duration, jobName, OUTCOMES } from "./lib/text.ts";
import { Ago, Confirm, count, money, Problem, Prose, sendOnEnter, TASK_STATUS, useAction, useDraft, useNow, Who } from "./ui.tsx";

const STEPS: Column[] = ["inbox", "pm_review", "design", "in_progress", "qa", "approval", "done"];

export function CardPage({ state, number }: { state: CompanyState; number: number }) {
  const card = Object.values(state.cards).find((card) => card.number === number);
  if (!card) return <Missing title={`There's no card ${number} in this company`} />;
  return <CardView key={card.id} card={card} state={state} />;
}

function CardView({ card, state }: { card: Card; state: CompanyState }) {
  const tasks = Object.values(state.tasks).filter((task) => task.cardId === card.id).sort((a, b) => a.number - b.number);
  const messages = Object.values(state.messages).filter((message) => message.cardId === card.id).sort((a, b) => a.createdAt - b.createdAt);
  const turns = Object.values(state.turns).filter((turn) => turn.cardId === card.id).sort((a, b) => b.startedAt - a.startedAt);
  const busy = Object.values(state.agents).filter((agent) => agent.activity.cardId === card.id && agent.activity.state !== "idle");
  const reviewing = card.column === "approval";
  const step = STEPS.indexOf(card.column);

  return (
    <>
      <p className="back"><Link to={urls.company(card.companyId)}>Back to {state.company?.name}</Link></p>
      <div className="page-head">
        <PageTitle title={card.title}>{card.title} <span className="number">#{card.number}</span></PageTitle>
        {isOpen(card) && <CancelButton card={card} branch={state.company?.defaultBranch} />}
      </div>

      {card.column === "cancelled" ? (
        <p className="strip held">You cancelled this card.</p>
      ) : (
        <ol className="track" aria-label="Progress">
          {STEPS.map((column, index) => (
            <li key={column} className={index < step || card.column === "done" ? "past" : index === step ? "here" : undefined} aria-current={index === step ? "step" : undefined}>
              {COLUMN_NAMES[column]}
            </li>
          ))}
        </ol>
      )}
      {busy.length > 0 && (
        <p className="now">
          {busy.map((agent) => <span key={agent.id}><Who id={agent.id} agents={state.agents} />: {agent.activity.detail ?? agent.activity.state}</span>)}
        </p>
      )}

      {card.needsYou && isOpen(card) && <ActionPanel card={card} state={state} />}

      <p className="jump"><a href="#conversation">Go to the conversation</a></p>
      <div className="card-layout">
        <div className="documents">
          {card.report && <Doc title="Final report"><Prose text={card.report} /></Doc>}
          <Doc title="What you asked for">
            {card.body.trim() ? <Prose text={card.body} /> : <p className="help">You only gave it a title.</p>}
          </Doc>
          <Doc title="Requirements" closed={tasks.length > 0}>
            {card.requirements ? <Prose text={card.requirements} /> : <p className="help">The Project Manager writes these first.</p>}
          </Doc>
          <Doc title="Design" closed={reviewing || card.column === "done"}>
            {card.design ? <Prose text={card.design} /> : <p className="help">The Architect writes this once the requirements are clear.</p>}
          </Doc>
          <Doc title="Tasks" note={tasks.length ? `${tasks.filter((task) => task.status === "merged").length} of ${tasks.length} passed` : undefined}>
            {tasks.length ? (
              <ol className="tasks">{tasks.map((task) => <TaskItem key={task.id} task={task} tasks={tasks} state={state} turns={turns} />)}</ol>
            ) : (
              <p className="help">The Architect splits the work into tasks when the design is ready.</p>
            )}
          </Doc>
          {/* A new one when the owner's turn comes, so that it opens by itself. */}
          <CodeChanges key={String(reviewing)} card={card} version={tasks.filter((task) => task.status === "merged").length} />
          <WorkLog card={card} turns={turns} tasks={tasks} state={state} />
        </div>
        <Conversation card={card} messages={messages} state={state} />
      </div>
    </>
  );
}

/** A section that starts open or closed, then stays how the owner left it. */
function Doc({ title, note, closed = false, children, onOpen }: { title: string; note?: string; closed?: boolean; children: ReactNode; onOpen?: () => void }) {
  const [open] = useState(!closed);
  return (
    <details className="box doc" open={open} onToggle={(event) => event.currentTarget.open && onOpen?.()}>
      <summary><h2>{title}</h2>{note && <span className="help">{note}</span>}</summary>
      {children}
    </details>
  );
}

// ---- What the owner can do -------------------------------------------------

function ActionPanel({ card, state }: { card: Card; state: CompanyState }) {
  const needs = card.needsYou!;
  const question = needs.messageId ? state.messages[needs.messageId] : undefined;
  // Nothing to answer and nothing to retry: the daily limit holds the work back.
  const onHold = needs.reason === "stuck" && !needs.messageId;
  const headings = { question: "Answer a question", approval: "Ready for your approval", failed: "Something went wrong", stuck: "The team is stuck" };
  return (
    <section className="act" aria-labelledby="act">
      <h2 id="act"><Flag /> {onHold ? "Work is on hold" : headings[needs.reason]}</h2>
      {question ? (
        <>
          <p><Who id={question.from} agents={state.agents} /> asked <Ago at={question.createdAt} /></p>
          <Prose text={question.body} />
        </>
      ) : (
        <p>{needs.text}</p>
      )}
      {needs.messageId ? (
        <Answer key={needs.messageId} card={card} messageId={needs.messageId} to={question?.from ?? null} state={state} />
      ) : needs.reason === "approval" ? (
        <Approval card={card} />
      ) : onHold ? (
        <div className="buttons"><Link to={urls.companySettings(card.companyId)} className="button">Open company settings</Link></div>
      ) : (
        <Retry card={card} />
      )}
    </section>
  );
}

function Answer({ card, messageId, to, state }: { card: Card; messageId: string; to: string | null; state: CompanyState }) {
  const { live } = useApp();
  const [text, setText] = useDraft(`answer:${messageId}`);
  const { busy, error, run } = useAction();
  // Old messages are not loaded. The Project Manager is the best guess for who asked.
  const agentId = to ?? Object.values(state.agents).find((agent) => agent.role === "pm")?.id;
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        if (!agentId) return;
        void run(async () => {
          live.put({ type: "message.updated", message: await api.sendMessage(card.id, { to: agentId, body: text.trim(), replyTo: messageId }) });
          setText("");
        });
      }}
    >
      <label>
        Your answer
        <textarea value={text} rows={3} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
      </label>
      <Problem text={error} />
      <div className="buttons"><button className="primary" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send answer"}</button></div>
    </form>
  );
}

function Approval({ card }: { card: Card }) {
  const { live } = useApp();
  const [text, setText] = useDraft(`changes:${card.id}`);
  const [asking, setAsking] = useState(text !== "");
  const { busy, error, run } = useAction();
  if (asking)
    return (
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void run(async () => {
            live.put({ type: "card.updated", card: await api.requestChanges(card.id, { body: text.trim() }) });
            setText("");
            setAsking(false);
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
          <button className="primary" disabled={busy || !text.trim()}>{busy ? "Sending…" : "Ask for changes"}</button>
          <button type="button" onClick={() => setAsking(false)}>Go back</button>
        </div>
      </form>
    );
  return (
    <>
      <Problem text={error} />
      <div className="buttons">
        <button type="button" className="primary" disabled={busy} onClick={() => run(async () => live.put({ type: "card.updated", card: await api.approve(card.id) }))}>
          {busy ? "Merging…" : "Approve and merge"}
        </button>
        <button type="button" disabled={busy} onClick={() => setAsking(true)}>Ask for changes</button>
      </div>
    </>
  );
}

function Retry({ card }: { card: Card }) {
  const { live } = useApp();
  const { busy, error, run } = useAction();
  return (
    <>
      <Problem text={error} />
      <div className="buttons">
        <button type="button" className="primary" disabled={busy} onClick={() => run(async () => live.put({ type: "card.updated", card: await api.retry(card.id) }))}>
          {busy ? "Starting…" : "Try again"}
        </button>
      </div>
    </>
  );
}

function CancelButton({ card, branch }: { card: Card; branch: string | undefined }) {
  const { live } = useApp();
  const [asking, setAsking] = useState(false);
  const { busy, error, run } = useAction();
  return (
    <>
      <button type="button" className="danger" onClick={() => setAsking(true)}>Cancel card</button>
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

// ---- Tasks and code --------------------------------------------------------

const usedBy = (turns: Turn[]) => turns.reduce((sum, turn) => sum + (turn.usage?.estimatedUsd ?? 0), 0);

function TaskItem({ task, tasks, turns, state }: { task: Task; tasks: Task[]; turns: Turn[]; state: CompanyState }) {
  const role = state.agents[task.assigneeId]?.role;
  const waitsFor = tasks.filter((other) => task.dependsOn.includes(other.id) && other.status !== "merged");
  const passed = task.status === "merged";
  const used = usedBy(turns.filter((turn) => turn.taskId === task.id));
  // With many tasks, only the ones being worked on start open.
  const [open] = useState(tasks.length <= 3 || (task.status !== "todo" && !passed && task.status !== "cancelled"));
  return (
    <li className={role && `role-${role}`}>
      <details open={open}>
      <summary>
      <h3>{task.number}. {task.title}</h3>
      <span className="task-facts">
        <span className={`status ${task.status}`}>{TASK_STATUS[task.status]}</span>
        <span><Who id={task.assigneeId} agents={state.agents} start /></span>
        {used > 0 && <span>About {money(used)} used</span>}
        {task.qaFailures > 0 && <span>Sent back {count(task.qaFailures, "time")}</span>}
        {task.status === "todo" && waitsFor.length > 0 && <span>Starts after task {waitsFor.map((other) => other.number).join(" and ")}</span>}
      </span>
      </summary>
      <div className="task-body">
      <Prose text={task.description} />
      {task.acceptance.length > 0 && (
        <>
          <h4>Done when</h4>
          <ul className={passed ? "criteria passed" : "criteria"}>{task.acceptance.map((line, index) => <li key={index}>{line}</li>)}</ul>
        </>
      )}
      {task.summary && <><h4>What was done</h4><Prose text={task.summary} /></>}
      {task.qaReport && <><h4>QA result</h4><Prose text={task.qaReport} /></>}
      </div>
      </details>
    </li>
  );
}

function CodeChanges({ card, version }: { card: Card; version: number }) {
  const startOpen = card.column === "approval";
  const [wanted, setWanted] = useState(startOpen);
  const [diff, setDiff] = useState<CardDiff | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  const hasBranch = card.branch !== null;

  useEffect(() => {
    if (!wanted || !hasBranch) return;
    let current = true;
    setError(null);
    api.diff(card.id).then(
      (result) => current && setDiff(result),
      (problem: Error) => current && setError(problem.message),
    );
    return () => void (current = false);
  }, [card.id, hasBranch, version, wanted, tries]);

  const files = useMemo(() => (diff ? parseDiff(diff.patch) : []), [diff]);
  // A large change starts as a list of files, so the rest of the page stays within reach.
  const small = files.reduce((sum, file) => sum + file.lines.length, 0) <= OPEN_LINES;
  const total = (key: "added" | "removed") => files.reduce((sum, file) => sum + file[key], 0);
  return (
    <Doc title="Code changes" closed={!startOpen} onOpen={() => setWanted(true)} note={files.length ? `${count(files.length, "file")}, +${total("added")} −${total("removed")}` : undefined}>
      {!hasBranch ? (
        <p className="help">No code yet.</p>
      ) : error ? (
        <><Problem text={error} /><button type="button" onClick={() => setTries(tries + 1)}>Try again</button></>
      ) : !diff ? (
        <p className="help" role="status">Loading the changes…</p>
      ) : files.length === 0 ? (
        <p className="help">Nothing merged into this card's branch yet. Work shows up here once a task passes QA.</p>
      ) : (
        <>
          {files.map((file, index) => <FileDiff key={`${index} ${file.name}`} file={file} startOpen={small} />)}
          {diff.truncated && <p className="help">This is only the first part. See the branch <code>{card.branch}</code> in your repository for all of it.</p>}
        </>
      )}
    </Doc>
  );
}

const OPEN_LINES = 400;
const LINES_AT_ONCE = 500;

/** Lines are only drawn while the file is open, and a long file comes in parts. */
const FileDiff = memo(function FileDiff({ file, startOpen }: { file: DiffFile; startOpen: boolean }) {
  const [open, setOpen] = useState(startOpen);
  const [shown, setShown] = useState(LINES_AT_ONCE);
  const left = file.lines.length - shown;
  return (
    <details className="file" open={open} onToggle={(event) => setOpen(event.currentTarget.open)}>
      <summary>
        <code>{file.name}</code>
        {file.note && <span className="help">{file.note}</span>}
        <span className="help"><span className="plus">+{file.added}</span> <span className="minus">−{file.removed}</span></span>
      </summary>
      {open && file.lines.length > 0 && (
        <pre tabIndex={0} aria-label={`Changes in ${file.name}`}>
          <span className="lines">
            {file.lines.slice(0, shown).map((line, index) => <span key={index} className={line.kind}>{line.text || " "}{"\n"}</span>)}
          </span>
        </pre>
      )}
      {open && left > 0 && <button type="button" onClick={() => setShown(shown + LINES_AT_ONCE)}>Show {Math.min(left, LINES_AT_ONCE)} more of {left} lines</button>}
    </details>
  );
});

// ---- Work log --------------------------------------------------------------

function WorkLog({ card, turns, tasks, state }: { card: Card; turns: Turn[]; tasks: Task[]; state: CompanyState }) {
  const missing = state.turnsSince !== null && card.createdAt < state.turnsSince;
  const total = `about ${money(usedBy(turns))}`;
  return (
    <Doc title="Work log" closed note={turns.length ? `${count(turns.length, "turn")}, ${total}` : undefined}>
      {turns.length === 0 ? (
        <p className="help">{missing ? "The turns for this card are too old to show." : "Nobody has worked on this yet."}</p>
      ) : (
        <>
          <p className="help">
            Amounts are estimates at API prices, not a bill. This ran on your Claude plan.
            {missing && " Older turns aren't shown, so this card used more than the total above."}
          </p>
          <ol className="turns">
            {turns.map((turn) => <TurnItem key={turn.id} turn={turn} task={tasks.find((task) => task.id === turn.taskId)} state={state} />)}
          </ol>
        </>
      )}
    </Doc>
  );
}

function TurnItem({ turn, task, state }: { turn: Turn; task: Task | undefined; state: CompanyState }) {
  const now = useNow();
  return (
    <li>
      <p><Who id={turn.agentId} agents={state.agents} start />: {jobName(turn.job)}{task && `, task ${task.number}`}</p>
      <p className="amount">{turn.usage ? money(turn.usage.estimatedUsd) : turn.endedAt === null ? "" : "Not known"}</p>
      <p className="help">
        {turn.endedAt === null ? `Working for ${duration(now - turn.startedAt)}` : `${duration(turn.endedAt - turn.startedAt)}, ${turn.outcome ? OUTCOMES[turn.outcome] : "ended"}`}
        {turn.error && `: ${turn.error}`}
      </p>
      <p className="help amount"><Ago at={turn.startedAt} /></p>
    </li>
  );
}

// ---- Conversation ----------------------------------------------------------

function Conversation({ card, messages, state }: { card: Card; messages: Message[]; state: CompanyState }) {
  const list = useRef<HTMLOListElement>(null);
  const atEnd = useRef(true);
  // Follow new messages, unless the owner scrolled up to read.
  const follow = () => {
    if (list.current && atEnd.current) list.current.scrollTop = list.current.scrollHeight;
  };
  useLayoutEffect(follow, [messages.length]);
  useEffect(() => {
    window.addEventListener("resize", follow);
    return () => window.removeEventListener("resize", follow);
  }, []);
  return (
    <section className="box conversation" aria-labelledby="conversation">
      <h2 id="conversation">Conversation</h2>
      {messages.length === 0 ? (
        <p className="help">Nobody has said anything about this card yet.</p>
      ) : (
        <ol
          ref={list}
          tabIndex={0}
          aria-label="Messages, oldest first"
          onScroll={({ currentTarget: el }) => void (atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40)}
        >
          {messages.map((message) => <MessageItem key={message.id} message={message} state={state} />)}
        </ol>
      )}
      <Composer card={card} state={state} />
    </section>
  );
}

const LONG = 600;

function MessageItem({ message, state }: { message: Message; state: CompanyState }) {
  const long = message.body.length > LONG;
  const [all, setAll] = useState(false);
  const role = state.agents[message.from]?.role;
  const task = message.taskId ? state.tasks[message.taskId] : undefined;
  return (
    <li className={`${role ? `role-${role}` : ""} ${message.from === "user" ? "mine" : ""}`}>
      <p className="message-head">
        <Who id={message.from} agents={state.agents} start /> to <Who id={message.to} agents={state.agents} />
        {task && <span>task {task.number}</span>}
        <Ago at={message.createdAt} />
      </p>
      <div className={long && !all ? "clamp" : undefined}><Prose text={message.body} /></div>
      {long && <button type="button" className="quiet" aria-expanded={all} onClick={() => setAll(!all)}>{all ? "Show less" : "Show all of it"}</button>}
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
      onSubmit={(event) => {
        event.preventDefault();
        void run(async () => {
          live.put({ type: "message.updated", message: await api.sendMessage(card.id, { to: person.id, body: text.trim() }) });
          setText("");
        });
      }}
    >
      <fieldset className="to">
        <legend>Write to</legend>
        {people.map((agent) => (
          <label key={agent.id} className={`role-${agent.role}`}>
            <input type="radio" name="to" checked={agent.id === person.id} onChange={() => setTo(agent.id)} />
            <span><span className="who">{agent.name}</span>, {agent.role === "pm" ? "Project Manager" : "Architect"}</span>
          </label>
        ))}
      </fieldset>
      <textarea aria-label={`Message to ${person.name}`} value={text} rows={3} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
      <Problem text={error} />
      <div className="buttons"><button disabled={busy || !text.trim()}>{busy ? "Sending…" : "Send"}</button></div>
    </form>
  );
}
