import { useApp } from "../app.tsx";
import { Link, urls } from "../lib/router.tsx";
import { Near } from "../near/near.tsx";

/** What waits for the owner in every company, each with a way straight to it. */
export function SuiteTray({ close }: { close(): void }) {
  const { companies, waiting } = useApp();
  const some = companies!.filter(({ company }) => waiting[company.id]?.cards.length);
  return (
    <Near kind="sheet slim" label="Your tray" close={close} back="Back to your suite" head={<h2>{some.length ? "Waiting for you" : "Nobody needs you"}</h2>}>
      {some.length === 0 && <p>When a team has a question or something to approve, it's here, whichever floor it's from.</p>}
      {some.map(({ company }) => (
        <section key={company.id} className="from-floor">
          <h3>{company.name}</h3>
          <ul className="pile">
            {waiting[company.id]!.cards.map((card) => <li key={card.id}><Link to={urls.card(company.id, card.number)}>{card.title}</Link><p className="help brief">{card.needsYou?.text}</p></li>)}
          </ul>
        </section>
      ))}
    </Near>
  );
}
