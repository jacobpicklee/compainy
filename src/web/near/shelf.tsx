import type { CSSProperties } from "react";
import { Link, urls } from "../lib/router.tsx";
import { cardsIn } from "../lib/room.ts";
import type { Close } from "../office.tsx";
import { Near } from "./near.tsx";

const SPINES = ["#a83f36", "#3567a8", "#3c7a36", "#96610f", "#7150a6", "#276e6b"];

/** Finished cards, as books. Their reports are inside. */
export function Shelf({ state, close }: Close) {
  const done = cardsIn(state, "done");
  return (
    <Near kind="shelf" label="Finished cards" close={close}>
      {done.length === 0 ? (
        <div className="books"><p>The shelf is empty. Finished cards go here.</p></div>
      ) : (
        <ul className="books">
          {done.map((card) => (
            <li key={card.id}>
              <Link to={urls.card(card.companyId, card.number)} title={card.title} style={{ "--spine": SPINES[card.number % SPINES.length], height: 250 + ((card.number * 53) % 50) } as CSSProperties}><span>{card.title}</span></Link>
            </li>
          ))}
        </ul>
      )}
    </Near>
  );
}
