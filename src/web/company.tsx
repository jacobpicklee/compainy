import { useState } from "react";
import type { Agent, Card, Column, Company, Task } from "../shared/types.ts";
import { Flag, PageTitle, useApp } from "./app.tsx";
import { api } from "./lib/api.ts";
import { Link, urls } from "./lib/router.tsx";
import { COLUMN_NAMES, needsOwner, type CompanyState, type FeedItem } from "./lib/state.ts";
import { Ago, byRole, count, money, Portrait, Problem, ROLE_NAMES, sendOnEnter, TASK_STATUS, useAction, useDraft, Who } from "./ui.tsx";

const BOARD: Column[] = ["inbox", "pm_review", "design", "in_progress", "qa", "approval", "done"];
const DONE_SHOWN = 6;

export function CompanyPage({ state }: { state: CompanyState }) {
  const { company, agents, cards, tasks } = state;
  const [showCancelled, setShowCancelled] = useState(false);
  if (!company) return null;
  const allCards = Object.values(cards);
  const cancelled = allCards.filter((card) => card.column === "cancelled").length;
  return (
    <>
      <div className="page-head">
        <PageTitle title={company.name} />
        <Usage company={company} />
        <PauseButton company={company} />
        <Link to={urls.companySettings(company.id)} className="button">Company settings</Link>
      </div>
      {company.paused && <p className="strip held">{company.name} is paused. Turns that are running will finish, and nothing new starts until you resume.</p>}

      <div className="company-layout">
        <section aria-label="Board" className="board-area">
          <div className="board" tabIndex={0} role="group" aria-label="Board columns, scroll sideways for more">
            {[...BOARD, ...(showCancelled ? (["cancelled"] as const) : [])].map((column) => (
              <BoardColumn
                key={column}
                column={column}
                companyId={company.id}
                cards={allCards.filter((card) => card.column === column)}
                tasks={Object.values(tasks)}
                agents={Object.values(agents)}
                isNew={allCards.length === 0}
              />
            ))}
          </div>
          {cancelled > 0 && (
            <button type="button" className="quiet" aria-pressed={showCancelled} onClick={() => setShowCancelled(!showCancelled)}>
              {showCancelled ? "Hide cancelled cards" : `Show ${count(cancelled, "cancelled card")}`}
            </button>
          )}
        </section>
        <Team state={state} />
        <Feed state={state} />
      </div>
    </>
  );
}

function Usage({ company }: { company: Company }) {
  const { companies } = useApp();
  const today = companies?.find((summary) => summary.company.id === company.id)?.todayUsd;
  if (today === undefined) return null;
  const limit = company.settings.dailyBudgetUsd;
  const used = today >= limit;
  return (
    <div className={used ? "usage used" : "usage"}>
      <p>
        <strong>About {money(today)}</strong> of {money(limit)} used today
        {used && <>. Nothing new starts until tomorrow, or until you <Link to={urls.companySettings(company.id)}>raise the limit</Link>.</>}
      </p>
      <p className="help">An estimate, not a bill. This runs on your Claude plan.</p>
    </div>
  );
}

function PauseButton({ company }: { company: Company }) {
  const { live } = useApp();
  const { busy, error, run } = useAction();
  return (
    <>
      <button
        type="button"
        disabled={busy}
        onClick={() => run(async () => live.put({ type: "company.updated", company: await api.updateCompany(company.id, { paused: !company.paused }) }))}
      >
        {company.paused ? "Resume work" : "Pause work"}
      </button>
      <Problem text={error} />
    </>
  );
}

// ---- Board -----------------------------------------------------------------

const EMPTY_COLUMN: Partial<Record<Column, string>> = {
  inbox: "No cards waiting to start",
  approval: "Nothing to approve",
  done: "Nothing finished yet",
};

function BoardColumn({ column, companyId, cards, tasks, agents, isNew }: {
  column: Column; companyId: string; cards: Card[]; tasks: Task[]; agents: Agent[]; isNew: boolean;
}) {
  const [all, setAll] = useState(false);
  const finished = column === "done" || column === "cancelled";
  const sorted = [...cards].sort((a, b) => (finished ? b.updatedAt - a.updatedAt : a.number - b.number));
  const shown = finished && !all ? sorted.slice(0, DONE_SHOWN) : sorted;
  return (
    <section className={cards.length || column === "inbox" ? "column" : "column empty"} aria-labelledby={`column-${column}`}>
      <h2 id={`column-${column}`}>
        {COLUMN_NAMES[column]} {cards.length > 0 && <span className="tally">{cards.length}<span className="sr-only"> cards</span></span>}
      </h2>
      {column === "inbox" && <AddCard companyId={companyId} isNew={isNew} />}
      <ul>
        {shown.map((card) => (
          <Tile key={card.id} card={card} tasks={tasks.filter((task) => task.cardId === card.id)} agents={agents.filter((agent) => agent.activity.cardId === card.id)} />
        ))}
      </ul>
      {cards.length === 0 && !isNew && <p className="help">{EMPTY_COLUMN[column] ?? "Empty"}</p>}
      {sorted.length > shown.length && <button type="button" className="quiet" onClick={() => setAll(true)}>Show all {sorted.length}</button>}
    </section>
  );
}

function AddCard({ companyId, isNew }: { companyId: string; isNew: boolean }) {
  const { live } = useApp();
  const [title, setTitle] = useDraft(`new-card-title:${companyId}`);
  const [body, setBody] = useDraft(`new-card-body:${companyId}`);
  const [open, setOpen] = useState(isNew || title !== "" || body !== "");
  const { busy, error, run } = useAction();

  if (!open) return <button type="button" className="primary add" onClick={() => setOpen(true)}>Add a card</button>;
  return (
    <form
      className="add-card"
      aria-label="Add a card"
      onSubmit={(event) => {
        event.preventDefault();
        const form = event.currentTarget;
        void run(async () => {
          live.put({ type: "card.updated", card: await api.createCard(companyId, { title: title.trim(), body: body.trim() }) });
          setTitle("");
          setBody("");
          form.querySelector("input")?.focus(); // ready for the next one
        });
      }}
    >
      {isNew && <p>Write your first card. Say what you want in your own words, and the team takes it from there.</p>}
      <label>
        What do you want?
        <input value={title} onChange={(event) => setTitle(event.target.value)} required maxLength={200} autoComplete="off" autoFocus={!isNew} />
      </label>
      <label>
        Anything they should know
        <textarea value={body} rows={4} onChange={(event) => setBody(event.target.value)} onKeyDown={sendOnEnter} />
      </label>
      <Problem text={error} />
      <div className="buttons">
        <button className="primary" disabled={busy}>{busy ? "Adding…" : "Add card"}</button>
        {!isNew && <button type="button" onClick={() => setOpen(false)}>Close</button>}
      </div>
    </form>
  );
}

function Tile({ card, tasks, agents }: { card: Card; tasks: Task[]; agents: Agent[] }) {
  const needs = needsOwner(card);
  const live = tasks.filter((task) => task.status !== "cancelled").sort((a, b) => a.number - b.number);
  return (
    <li className={needs ? "tile needs-owner" : "tile"}>
      {needs && <p className="ribbon"><Flag /> Needs you</p>}
      <h3>
        <Link to={urls.card(card.companyId, card.number)} className="cover">{card.title}</Link>
      </h3>
      <p className="tile-foot">
        <span className="number">#{card.number}</span>
        {live.length > 0 && (
          <span className="pips" role="img" aria-label={`${live.filter((task) => task.status === "merged").length} of ${count(live.length, "task")} passed`}>
            {live.map((task) => <i key={task.id} className={`pip ${task.status}`} title={`${task.title}: ${TASK_STATUS[task.status]}`} />)}
          </span>
        )}
        {[...agents].sort(byRole).map((agent) => (
          <span key={agent.id} className="on-it"><Portrait agent={agent} size={20} /><span className={`who role-${agent.role}`}>{agent.name}</span></span>
        ))}
      </p>
    </li>
  );
}

// ---- Beside the board ------------------------------------------------------

const DOING: Record<Agent["activity"]["state"], string> = {
  idle: "Free", thinking: "Thinking", reading: "Reading", typing: "Writing", running: "Running a command", talking: "Talking", waiting: "Waiting for an answer",
};

function Team({ state }: { state: CompanyState }) {
  return (
    <section className="box team" aria-labelledby="team">
      <h2 id="team">Team</h2>
      <ul>
        {Object.values(state.agents).sort(byRole).map((agent) => {
          const { activity } = agent;
          const card = activity.cardId ? state.cards[activity.cardId] : undefined;
          return (
            <li key={agent.id} className={activity.state === "idle" ? "free" : undefined}>
              <Portrait agent={agent} />
              <div>
                <p><span className={`who role-${agent.role}`}>{agent.name}</span> <span className="help">{ROLE_NAMES[agent.role]}</span></p>
                <p className="doing">
                  {activity.detail ?? DOING[activity.state]}
                  {card && <> <Link to={urls.card(card.companyId, card.number)} title={card.title}>#{card.number}</Link></>}
                </p>
              </div>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Feed({ state }: { state: CompanyState }) {
  return (
    <section className="box feed" aria-labelledby="feed">
      <h2 id="feed">What's happening</h2>
      {state.feed.length === 0 ? (
        <p className="help">Quiet so far. Once the team picks up a card, you can follow along here.</p>
      ) : (
        <ol tabIndex={0} aria-label="Activity, newest first">
          {state.feed.map((item) => <FeedLine key={item.seq} item={item} state={state} />)}
        </ol>
      )}
    </section>
  );
}

function FeedLine({ item, state }: { item: FeedItem; state: CompanyState }) {
  const card = item.cardId ? state.cards[item.cardId] : undefined;
  const agent = state.agents[item.actor];
  return (
    <li className={`tone-${item.tone} ${agent ? `role-${agent.role}` : ""}`}>
      <p>
        {item.actor !== "system" && <><Who id={item.actor} agents={state.agents} start /> </>}
        {item.text}
        {item.to && <> <Who id={item.to} agents={state.agents} /></>}
      </p>
      {item.quote && <p className="quote">{item.quote}</p>}
      <p className="help about">
        {card && <Link to={urls.card(card.companyId, card.number)}>#{card.number} {card.title}</Link>}
        <Ago at={item.at} />
      </p>
    </li>
  );
}
