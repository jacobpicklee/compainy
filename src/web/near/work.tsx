// How the work on a card went: its tasks, its code, and who spent how long on it.
import { memo, useEffect, useMemo, useState, type ReactNode } from "react";
import type { Card, CardDiff, Task, Turn } from "../../shared/types.ts";
import { api } from "../lib/api.ts";
import { parseDiff, type DiffFile } from "../lib/diff.ts";
import type { CompanyState } from "../lib/state.ts";
import { count, duration, jobName, OUTCOMES } from "../lib/text.ts";
import { Ago, money, Problem, Prose, TASK_STATUS, useNow, Who } from "../ui.tsx";
import { Pictures } from "./pictures.tsx";

/** A section that starts open or closed, then stays how the owner left it. */
export function Doc({ title, note, closed = false, children, onOpen }: { title: string; note?: string; closed?: boolean; children: ReactNode; onOpen?: () => void }) {
  const [open] = useState(!closed);
  return (
    <details className="doc" open={open} onToggle={(event) => event.currentTarget.open && onOpen?.()}>
      <summary><h3>{title}</h3>{note && <span className="help">{note}</span>}</summary>
      {children}
    </details>
  );
}

// ---- Tasks and code --------------------------------------------------------

const usedBy = (turns: Turn[]) => turns.reduce((sum, turn) => sum + (turn.usage?.estimatedUsd ?? 0), 0);

export function TaskItem({ task, tasks, turns, state }: { task: Task; tasks: Task[]; turns: Turn[]; state: CompanyState }) {
  const waitsFor = tasks.filter((other) => task.dependsOn.includes(other.id) && other.status !== "merged");
  const passed = task.status === "merged";
  const used = usedBy(turns.filter((turn) => turn.taskId === task.id));
  const sentBack = task.qaFailures + (task.reviewRounds ?? 0);
  // With many tasks, only the ones being worked on start open.
  const [open] = useState(tasks.length <= 3 || (task.status !== "todo" && !passed && task.status !== "cancelled"));
  return (
    <li>
      <details open={open}>
        <summary>
          <h4>{task.number}. {task.title}</h4>
          <span className="task-facts">
            <span className={`status ${task.status}`}>{TASK_STATUS[task.status]}</span>
            <span><Who id={task.assigneeId} agents={state.agents} start /></span>
            {used > 0 && <span>About {money(used)} used</span>}
            {sentBack > 0 && <span>Sent back {count(sentBack, "time")}</span>}
            {task.status === "todo" && waitsFor.length > 0 && <span>Starts after task {waitsFor.map((other) => other.number).join(" and ")}</span>}
          </span>
        </summary>
        <div className="task-body">
          <Prose text={task.description} />
          {task.acceptance.length > 0 && (
            <>
              <h5>Done when</h5>
              <ul className={passed ? "criteria passed" : "criteria"}>{task.acceptance.map((line, index) => <li key={index}>{line}</li>)}</ul>
            </>
          )}
          {task.summary && <><h5>What was done</h5><Prose text={task.summary} /></>}
          <Pictures pictures={task.pictures} />
          {task.review && <><h5>Code review</h5><Prose text={task.review} /></>}
          {task.qaReport && <><h5>QA result</h5><Prose text={task.qaReport} /></>}
        </div>
      </details>
    </li>
  );
}

export function CodeChanges({ card, version }: { card: Card; version: number }) {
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
        <><Problem text={error} /><button type="button" className="plain" onClick={() => setTries(tries + 1)}>Try again</button></>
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
      {open && left > 0 && <button type="button" className="plain" onClick={() => setShown(shown + LINES_AT_ONCE)}>Show {Math.min(left, LINES_AT_ONCE)} more of {left} lines</button>}
    </details>
  );
});

// ---- Work log --------------------------------------------------------------

export function WorkLog({ card, turns, tasks, state }: { card: Card; turns: Turn[]; tasks: Task[]; state: CompanyState }) {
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
