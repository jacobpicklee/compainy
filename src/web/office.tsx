// A company's office, as it is right now, and what the owner looks at closely in it.
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { Place, useApp } from "./app.tsx";
import { api } from "./lib/api.ts";
import { cameFrom, leave, navigate, urls, type Route } from "./lib/router.tsx";
import { happenings, noticesFor, roomOf } from "./lib/room.ts";
import type { CompanyState } from "./lib/state.ts";
import { count } from "./lib/text.ts";
import { Board } from "./near/board.tsx";
import { CardSheet } from "./near/card.tsx";
import { Computer } from "./near/computer.tsx";
import { Ideas } from "./near/ideas.tsx";
import { Lift } from "./near/lift.tsx";
import { Near } from "./near/near.tsx";
import { Newspaper } from "./near/newspaper.tsx";
import { Shelf } from "./near/shelf.tsx";
import { Talk } from "./near/talk.tsx";
import { Tray } from "./near/tray.tsx";
import { Whiteboard } from "./near/whiteboard.tsx";
import type { Use } from "./office/layout.ts";
import { steady } from "./office/props.ts";
import { Room, type Handoff, type Saying } from "./office/room.tsx";
import { formatWhen, useAction, useHour, useNow } from "./ui.tsx";

/** What everything that's held close gets. */
export interface Close {
  state: CompanyState;
  /** Puts it back. */
  close(): void;
}

/** `route` is null while the owner is on their way to another place. */
export function Office({ route, state }: { route: Route | null; state: CompanyState }) {
  const { companies, status, notices, live } = useApp();
  const company = state.company!;
  const { hour, christmas } = useHour(status?.settings.christmas);
  const day = new Date(useNow()).setHours(12, 0, 0, 0);
  const room = useMemo(() => roomOf(state, day), [state.agents, state.cards, state.ideas, state.messages, state.turns, day]);
  const life = useLife(state);
  const lights = useAction();
  const here = urls.company(company.id);
  const goBack = useCallback(() => leave(here), [here]);
  const todayUsd = companies?.find((summary) => summary.company.id === company.id)?.todayUsd;

  const openTray = () => {
    const waiting = Object.values(state.cards).filter((card) => card.column === "approval");
    navigate(waiting.length === 1 ? urls.card(company.id, waiting[0]!.number) : urls.thing(company.id, "tray"));
  };
  const use = (what: Use) => {
    switch (what) {
      case "lights":
        return void lights.run(async () => live.put({ type: "company.updated", company: await api.updateCompany(company.id, { paused: !company.paused }) }));
      case "papers": return openTray();
      case "computer": return navigate(urls.companySettings(company.id));
      case "clock": return;
      default: return navigate(urls.thing(company.id, what));
    }
  };

  const focus = route && focusOf(route);
  useReturningFocus(focus);
  const [sign] = [...notices, ...noticesFor({ lost: false, pause: null, company, todayUsd, when: formatWhen })];
  return (
    <main>
      <Place>The office of {company.name}</Place>
      <Room
        {...room} {...life} theme={steady(company.theme)} lights={!company.paused} hour={hour} christmas={christmas} focus={focus} liftOpen={focus === "lift"}
        labels={{
          board: "The task board", lift: "The elevator, to other companies and the street", papers: room.papers ? "Papers on your desk to approve" : "Your tray, empty",
          computer: "Your computer, with the company's settings", whiteboard: "The whiteboard, with the current design", shelf: "The bookshelf, with finished cards", news: "Today's paper",
          ideas: `The ideas board, with ${count(room.ideas?.length ?? 0, "open idea")}`,
          lights: company.paused ? "Turn the lights on and start work again" : "Turn the lights off and pause work",
        }}
        sign={
          lights.error ? { text: "The switch is stuck", label: lights.error, onClick: () => use("lights") }
          : sign ? { text: sign.short, label: sign.long, onClick: sign.kind === "lost" ? live.retryNow : () => use("computer") }
          : null
        }
        onUse={use} onPerson={(id) => navigate(urls.person(company.id, id))}
      />
      <p className="sr-only" role="status">{lights.error ?? (company.paused ? `${company.name} is paused. Work that's going on will finish, and nothing new starts.` : "")}</p>
      {route && <Held route={route} state={state} close={goBack} />}
    </main>
  );
}

function Held({ route, state, close }: Close & { route: Route }) {
  switch (route.page) {
    case "card": {
      const card = Object.values(state.cards).find(({ number }) => number === route.number);
      if (!card) return <Near kind="sheet slim" label="Card not found" close={close} head={<h2>There's no card {route.number} here</h2>}><p>It may belong to another company, or the link may be wrong.</p></Near>;
      // Back to the board, the shelf or wherever the card was found.
      const from = cameFrom();
      const found = from?.startsWith(`${urls.company(card.companyId)}/`) && !from.includes("/cards/") ? from : null;
      return <CardSheet key={card.id} card={card} state={state} close={found ? () => leave(found) : close} back={found ? "Put it back" : undefined} done={close} />;
    }
    case "person": {
      const agent = state.agents[route.agentId];
      if (!agent || agent.away) return <Near kind="sheet slim" label="Nobody here" close={close} head={<h2>Nobody here by that name</h2>}><p>They may have left, or the link may be wrong.</p></Near>;
      return <Talk key={agent.id} agent={agent} state={state} close={close} />;
    }
    case "company-settings": return <Computer state={state} close={close} />;
    case "thing":
      switch (route.thing) {
        case "board": return <Board state={state} close={close} />;
        case "tray": return <Tray state={state} close={close} />;
        case "lift": return <Lift state={state} close={close} />;
        case "whiteboard": return <Whiteboard state={state} close={close} />;
        case "shelf": return <Shelf state={state} close={close} />;
        case "ideas": return <Ideas state={state} close={close} />;
        case "news": return <Newspaper state={state} close={close} />;
      }
  }
  return null;
}

/** What in the room the owner is bent over. */
function focusOf(route: Route): string | null {
  switch (route.page) {
    case "card": return "board";
    case "person": return route.agentId;
    case "company-settings": return "computer";
    case "thing": return route.thing === "tray" ? "papers" : route.thing;
    default: return null;
  }
}

/** After a link straight to something, there's no button that the browser can give the focus back to. */
function useReturningFocus(focus: string | null) {
  const last = useRef(focus);
  useEffect(() => {
    if (focus === null && last.current !== null && document.activeElement === document.body) {
      const name = CSS.escape(last.current);
      document.querySelector<HTMLElement>(`[data-use="${name}"], [data-person="${name}"]`)?.focus({ preventScroll: true });
    }
    last.current = focus;
  }, [focus]);
}

/** New messages become walks and words. What was said before the owner came in isn't repeated. */
function useLife({ messages, agents }: CompanyState) {
  const [handoff, setHandoff] = useState<Handoff | null>(null);
  const [saying, setSaying] = useState<Saying | null>(null);
  const before = useRef(messages);
  const count = useRef(0);
  const free = useRef(0);
  useEffect(() => {
    const news = happenings(before.current, messages, agents, Date.now());
    before.current = messages;
    for (const { from, to, text } of news) {
      const id = ++count.current;
      // One after the other, because the room takes one at a time.
      const at = (free.current = Math.max(Date.now(), free.current + 400));
      setTimeout(() => (to ? setHandoff({ id, from, to, text }) : setSaying({ id, who: from, text })), at - Date.now());
    }
  }, [messages, agents]);
  return { handoff, saying };
}
