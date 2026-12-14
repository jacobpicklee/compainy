import { Link, urls } from "../lib/router.tsx";
import { cardsIn } from "../lib/room.ts";
import type { Close } from "../office.tsx";
import { Near } from "./near.tsx";

/** Everything that waits for the owner's approval. */
export function Tray({ state, close }: Close) {
  const cards = cardsIn(state, "approval");
  return (
    <Near kind="sheet slim" label="Your tray" close={close} head={<h2>{cards.length === 0 ? "Nothing to look at" : "For you to approve"}</h2>}>
      {cards.length === 0 ? (
        <p>When the team finishes something, it lands here for you to approve.</p>
      ) : (
        <ul className="pile">
          {cards.map((card) => <li key={card.id}><Link to={urls.card(card.companyId, card.number)}>{card.title}</Link><p className="help">{card.needsYou?.text}</p></li>)}
        </ul>
      )}
    </Near>
  );
}
