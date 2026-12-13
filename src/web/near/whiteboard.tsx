import { useState } from "react";
import { Link, urls } from "../lib/router.tsx";
import { currentPlans } from "../lib/room.ts";
import type { Close } from "../office.tsx";
import { Prose, TASK_STATUS, Who } from "../ui.tsx";
import { Near } from "./near.tsx";

/** The design the team works by, with its tasks as boxes and arrows. */
export function Whiteboard({ state, close }: Close) {
  const plans = currentPlans(state);
  const [wanted, setWanted] = useState<string | null>(null);
  const card = plans.find(({ id }) => id === wanted) ?? plans[0];
  const tasks = Object.values(state.tasks).filter((task) => task.cardId === card?.id && task.status !== "cancelled").sort((a, b) => a.number - b.number);
  return (
    <Near kind="white" label="Whiteboard" close={close}>
      {card ? (
        <>
          <h2><Link to={urls.card(card.companyId, card.number)}>{card.title}</Link></h2>
          {tasks.length > 0 && (
            <ol>
              {tasks.map((task) => <li key={task.id} data-passed={task.status === "merged" || undefined}>{task.title}<span><Who id={task.assigneeId} agents={state.agents} />, {TASK_STATUS[task.status].toLowerCase()}</span></li>)}
            </ol>
          )}
          <Prose text={card.design!} />
          {plans.length > 1 && (
            <div className="buttons">
              {plans.filter((plan) => plan !== card).map((plan) => <button key={plan.id} type="button" className="plain" onClick={() => setWanted(plan.id)}>{plan.title}</button>)}
            </div>
          )}
        </>
      ) : (
        <><h2>Nothing drawn yet</h2><p>The Architect draws here once the requirements of a card are clear.</p></>
      )}
    </Near>
  );
}
