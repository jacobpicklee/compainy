import { useState } from "react";
import { Link, urls } from "../lib/router.tsx";
import type { CompanyState, FeedItem } from "../lib/state.ts";
import type { Close } from "../office.tsx";
import { Ago, useNow, Who } from "../ui.tsx";
import { Near } from "./near.tsx";

const SHOWN = 14;

/** What happened lately, the newest first. */
export function Newspaper({ state, close }: Close) {
  const [all, setAll] = useState(false);
  const hour = new Date(useNow()).getHours();
  const [first, ...rest] = state.feed;
  const shown = all ? rest : rest.slice(0, SHOWN);
  return (
    <Near kind="paper" label="Today's paper" close={close} head={<p className="masthead">{state.company!.name} {hour < 12 ? "Morning Post" : "Evening Post"}</p>}>
      {first ? (
        <>
          <h2><Story item={first} state={state} /></h2>
          <Byline item={first} state={state} />
          {shown.length > 0 && <ul>{shown.map((item) => <li key={item.seq}><p><Story item={item} state={state} /></p><Byline item={item} state={state} /></li>)}</ul>}
          {rest.length > shown.length && <button type="button" className="quiet" onClick={() => setAll(true)}>Read on</button>}
        </>
      ) : (
        <><h2>No news today</h2><p>Once the team picks up a card, you can read about it here.</p></>
      )}
    </Near>
  );
}

const Story = ({ item, state }: { item: FeedItem; state: CompanyState }) => (
  <>
    {item.actor !== "system" && <><Who id={item.actor} agents={state.agents} start /> </>}
    {item.text}
    {item.to && <> <Who id={item.to} agents={state.agents} /></>}
    {item.quote && <>: <q>{item.quote}</q></>}
  </>
);

function Byline({ item, state }: { item: FeedItem; state: CompanyState }) {
  const card = item.cardId ? state.cards[item.cardId] : undefined;
  return (
    <p className="byline">
      {card && <Link to={urls.card(card.companyId, card.number)}>{card.title}</Link>}
      <Ago at={item.at} />
    </p>
  );
}
