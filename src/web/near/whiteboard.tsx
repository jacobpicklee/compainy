import { useState } from "react";
import { Link, urls } from "../lib/router.tsx";
import { currentPlans } from "../lib/room.ts";
import type { Close } from "../office.tsx";
import { Prose, TASK_STATUS, Who } from "../ui.tsx";
import { Near, Scroll } from "./near.tsx";

/** The design the team works by, with its tasks as boxes and arrows. */
export function Whiteboard({ state, close }: Close) {
  const plans = currentPlans(state);
  const [wanted, setWanted] = useState<string | null>(null);
  const card = plans.find(({ id }) => id === wanted) ?? plans[0];
  const tasks = Object.values(state.tasks).filter((task) => task.cardId === card?.id && task.status !== "cancelled").sort((a, b) => a.number - b.number);
  if (!card) return <Near kind="white" label="Whiteboard" close={close} head={<h2>Nothing drawn yet</h2>}><p>Plans of cards from before one developer built all of a card hang here.</p></Near>;
  return (
    <Near
      kind="white" label="Whiteboard" close={close} split
      head={
        <>
          <h2><Link to={urls.card(card.companyId, card.number)}>{card.title}</Link></h2>
          {plans.length > 1 && (
            <select aria-label="Design to look at" value={card.id} onChange={(event) => setWanted(event.target.value)}>
              {plans.map(({ id, title }) => <option key={id} value={id}>{title}</option>)}
            </select>
          )}
        </>
      }
    >
      {tasks.length > 0 && (
        <Scroll key={`tasks ${card.id}`} className="plan" label="Tasks">
          <ol>
            {tasks.map(({ id, title, status, assigneeId }) => (
              <li key={id} data-passed={status === "merged" || undefined} data-busy={(status !== "merged" && status !== "todo") || undefined}>
                {title}<span><Who id={assigneeId} agents={state.agents} />, {TASK_STATUS[status].toLowerCase()}</span>
              </li>
            ))}
          </ol>
        </Scroll>
      )}
      <Scroll key={card.id} className="design" label="Design"><Prose text={card.design!} /></Scroll>
    </Near>
  );
}
