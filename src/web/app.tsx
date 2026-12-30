// The building. The address says where the owner is: on the street, in a company's
// office, in the suite on top or in the basement, with or without something held close. The lift's doors shut on the way.
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Card, CompanySummary, EngineStatus } from "../shared/types.ts";
import { Confetti } from "./confetti.tsx";
import { Front } from "./front.tsx";
import { Basement } from "./basement/basement.tsx";
import { access } from "./lib/access.ts";
import { api, ApiError, basement as basementApi } from "./lib/api.ts";
import { BasementConnection } from "./lib/basement-live.ts";
import { pendingOrders, type BasementState } from "./lib/basement.ts";
import type { ConnectionDeps } from "./lib/connection.ts";
import { Live, type LiveView } from "./lib/live.ts";
import { navigate, parsePath, usePath, type Route } from "./lib/router.tsx";
import { isWaiting, noticesFor, visitorFor, type Notice } from "./lib/room.ts";
import { fromSnapshot, type CompanyState } from "./lib/state.ts";
import { count } from "./lib/text.ts";
import { Locked, useLocked } from "./locked.tsx";
import { useStill } from "./office/stage.ts";
import { Office } from "./office.tsx";
import { Suite } from "./suite/suite.tsx";
import { formatWhen } from "./ui.tsx";

// ---- What everything can use -----------------------------------------------

interface AppData {
  status: EngineStatus | null;
  companies: CompanySummary[] | null;
  reloadCompanies: () => void;
  /** Who waits for the owner in each company, by company id. */
  waiting: Record<string, Waiting>;
  live: Live;
  /** Known everywhere but in an office, once it has loaded. */
  basement: BasementState | null;
  /** Signs that hang everywhere. */
  notices: Notice[];
  celebrate: () => void;
}
export interface Waiting {
  /** Oldest first. */
  cards: Card[];
  agentIds: string[];
}

const AppContext = createContext<AppData | null>(null);
export const useApp = () => useContext(AppContext)!;

function waitingIn(state: Pick<CompanyState, "cards" | "agents" | "messages" | "turns">): Waiting {
  const cards = Object.values(state.cards).filter(isWaiting).sort((a, b) => a.number - b.number);
  return { cards, agentIds: cards.flatMap((card: Card) => visitorFor(card, state)?.id ?? []) };
}

const POLL = 5_000;
const DETAILS_MAX_AGE = 30_000;
/** A page that was hidden for longer than this may have lost its connection without noticing. */
const ASLEEP = 5_000;

/**
 * The company list has no events of its own, so ask for it every few seconds.
 * It only counts the cards that need the owner. To know who waits with them, also
 * load the companies that have some, when something about them changed.
 */
function useCompanies(currentId: string | null) {
  const [companies, setCompanies] = useState<CompanySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, Waiting & { key: string; at: number }>>({});
  const known = useRef(details);
  known.current = details;
  const current = useRef(currentId);
  current.current = currentId;

  const reload = useRef(async () => {
    try {
      const list = await api.companies();
      setCompanies(list);
      setError(null);
      for (const { company, needsYou, openCards, todayUsd } of list) {
        if (needsYou === 0 || company.id === current.current) continue;
        const key = `${needsYou} ${openCards} ${todayUsd}`;
        const old = known.current[company.id];
        if (old?.key === key && Date.now() - old.at < DETAILS_MAX_AGE) continue;
        const state = fromSnapshot(await api.company(company.id));
        setDetails((all) => ({ ...all, [company.id]: { key, at: Date.now(), ...waitingIn(state) } }));
      }
    } catch (problem) {
      setError((problem as Error).message);
    }
  }).current;

  useEffect(() => {
    void reload();
    const timer = setInterval(reload, POLL);
    return () => clearInterval(timer);
  }, [reload, currentId]);

  return { companies, error, details, reload };
}

const connecting: ConnectionDeps = {
  openSocket: () => new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`, access.socketProtocols()),
  isMissing: (problem) => problem instanceof ApiError && problem.status === 404,
};
/** Without anything to follow. */
const nothing = { subscribe: () => () => {}, view: () => null };

export function App() {
  const path = usePath();
  const route = useMemo(() => parsePath(path), [path]);
  const companyId = "companyId" in route ? route.companyId : null;
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const { companies, error, details, reload } = useCompanies(companyId);
  const [party, setParty] = useState(0);

  const live = useMemo(
    () => new Live(companyId, { ...connecting, fetchSnapshot: api.company, fetchHistory: api.history, fetchStatus: api.status, onStatus: setStatus }),
    [companyId],
  );
  const view = useSyncExternalStore(live.subscribe, live.getView);
  // The street shows the basement too, so it's the same connection on the way down.
  const inBasement = route.page === "basement";
  const inSuite = route.page === "suite";
  const outside = companyId === null && route.page !== "missing";
  const cellar = useMemo(() => (outside ? new BasementConnection({ ...connecting, isMissing: () => false, fetchSnapshot: basementApi.snapshot }) : null), [outside]);
  const below = useSyncExternalStore(cellar?.subscribe ?? nothing.subscribe, cellar?.getView ?? nothing.view);

  useEffect(() => {
    live.start();
    cellar?.start();
    const wake = () => {
      live.wake();
      cellar?.wake();
      void reload();
    };
    let hiddenAt = Date.now();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (Date.now() - hiddenAt > ASLEEP) wake();
      else {
        live.retryNow();
        cellar?.retryNow();
      }
    };
    // Safari can also bring back a whole page as it was left.
    const onShow = (event: PageTransitionEvent) => event.persisted && wake();
    document.addEventListener("visibilitychange", onVisibility);
    window.addEventListener("pageshow", onShow);
    window.addEventListener("online", wake);
    return () => {
      document.removeEventListener("visibilitychange", onVisibility);
      window.removeEventListener("pageshow", onShow);
      window.removeEventListener("online", wake);
      live.stop();
      cellar?.stop();
    };
  }, [live, cellar, reload]);

  const locked = useLocked();
  useEffect(() => {
    if (locked) return;
    live.retryNow();
    cellar?.retryNow();
    void reload();
  }, [locked, live, cellar, reload]);

  const waiting = useMemo(() => {
    const all: Record<string, Waiting> = {};
    for (const { company, needsYou } of companies ?? []) if (needsYou > 0 && details[company.id]) all[company.id] = details[company.id]!;
    if (companyId && view.state) all[companyId] = waitingIn(view.state);
    return all;
  }, [view.state, companies, details, companyId]);

  const lost = useLasting(view.link === "lost" || (inBasement && below?.link === "lost"));
  const notices = useMemo(() => noticesFor({ lost, pause: status?.usagePause ?? null, when: formatWhen }), [lost, status?.usagePause]);
  const reloadCompanies = () => void reload();
  const data: AppData = { status, companies, reloadCompanies, waiting, live, basement: below?.state ?? null, notices, celebrate: () => setParty((n) => n + 1) };

  const people = Object.values(waiting).reduce((sum, { cards }) => sum + cards.length, 0);
  const orders = below?.state ? pendingOrders(below.state).length : 0;
  const title = titleOf(route, view);
  useEffect(() => {
    document.title = `${people + orders ? `(${people + orders}) Needs you · ` : ""}${title ? `${title} · ` : ""}compAIny`;
  }, [title, people, orders]);

  const trouble =
    route.page === "missing" ? { title: "There's nothing at this address", body: "It may have moved, or the link may be wrong." }
    : companyId && view.error?.missing ? { title: "This floor is empty", body: "The company you're looking for isn't here." }
    : companyId && !view.state && view.error ? { title: "The door is stuck", body: view.error.text, retry: live.retryNow }
    : inBasement && !below?.state && below?.error ? { title: "The door is stuck", body: below.error.text, retry: cellar!.retryNow }
    : !companyId && !inBasement && !companies && error ? { title: "The building is closed", body: error, retry: reloadCompanies }
    : null;
  return (
    <AppContext value={data}>
      <Journey
        to={route.page === "missing" ? "nowhere" : (companyId ?? (inBasement ? "basement" : inSuite ? "suite" : "street"))}
        ready={companyId ? view.state !== null : inBasement ? below?.state != null : companies !== null}
        trouble={trouble}
        route={route} state={view.state} basement={cellar && below?.state ? { state: below.state, live: cellar } : null}
      />
      {party > 0 && <Confetti key={party} />}
      <div className="sr-only" role="status">
        {notices.map(({ kind, long }) => <p key={kind}>{long}</p>)}
        {people > 0 && <p>{count(people, "card needs", "cards need")} you</p>}
        {orders > 0 && <p>{count(orders, "work order in the basement needs", "work orders in the basement need")} you</p>}
      </div>
      <Locked />
    </AppContext>
  );
}

function titleOf(route: Route, { state }: LiveView): string {
  if (route.page === "settings") return "Front desk";
  if (route.page === "new-company") return "New company";
  if (route.page === "missing") return "Not found";
  if (route.page === "basement") return "The basement";
  if (route.page === "suite") return "The CEO suite";
  const card = route.page === "card" && Object.values(state?.cards ?? {}).find(({ number }) => number === route.number);
  return [card && card.title, state?.company?.name].filter(Boolean).join(" · ");
}

// ---- Going from one place to another ---------------------------------------

/** "street", "suite", "basement", "nowhere" or a company's id. */
type Place = string;
interface Trouble {
  title: string;
  body: string;
  retry?: () => void;
}

/** Shows the place you were in until the doors have shut, and the new one once there's something to see. */
function Journey({ to, ready, trouble, route, state, basement }: {
  to: Place; ready: boolean; trouble: Trouble | null; route: Route; state: CompanyState | null; basement: { state: BasementState; live: BasementConnection } | null;
}) {
  const still = useStill();
  const [shown, setShown] = useState(to);
  const [shut, setShut] = useState(to !== "street");
  const there = shown === to;
  // The place that's being left keeps what it had.
  const last = useRef({ state, basement });
  if (there) last.current = { state, basement };

  useEffect(() => {
    if (shown === to) return;
    if (still) return setShown(to);
    const onStreet = shown === "street";
    const timers = [setTimeout(() => setShut(true), onStreet ? 260 : 0), setTimeout(() => setShown(to), onStreet ? 900 : 640)];
    return () => timers.forEach(clearTimeout);
  }, [shown, to, still]);
  useEffect(() => {
    if (!shut || !there || !ready) return;
    const timer = setTimeout(() => setShut(false), still ? 0 : 350);
    return () => clearTimeout(timer);
  }, [shut, there, ready, still]);

  // A heading for screen readers takes the focus in a new place, but not on the first page.
  const first = useRef(to);
  useEffect(() => {
    if (shut || !there || first.current === to) return;
    first.current = "";
    const heading = document.querySelector<HTMLElement>("h1");
    if (!document.querySelector("dialog[open]")) heading?.focus({ preventScroll: true });
  }, [shut, there, to]);

  const here = there ? route : null;
  return (
    <>
      {shown === "street" ? <Front route={here} entering={there ? null : to} />
        : shown === "suite" ? <Suite route={here} />
        : shown === "basement" ? last.current.basement && <Basement route={here} {...last.current.basement} />
        : last.current.state?.company && <Office key={shown} route={here} state={last.current.state} />}
      <Doors shut={shut || (there && (trouble !== null || (!ready && to !== "street")))} trouble={there ? trouble : null} waiting={there && !ready} onStreet={to === "street"} />
    </>
  );
}

function Doors({ shut, trouble, waiting, onStreet }: { shut: boolean; trouble: Trouble | null; waiting: boolean; onStreet: boolean }) {
  const slow = useLasting(waiting && !trouble);
  return (
    <div className="doors" data-shut={shut || undefined}>
      <i /><i />
      {trouble && (
        <div className="taped" role="alert">
          <h1 tabIndex={-1}>{trouble.title}</h1>
          <p>{trouble.body}</p>
          <div className="buttons">
            {trouble.retry && <button type="button" className="ink" onClick={trouble.retry}>Try again</button>}
            {!onStreet && <button type="button" className={trouble.retry ? "plain" : "ink"} onClick={() => navigate("/")}>To the street</button>}
          </div>
        </div>
      )}
      {slow && <p className="between-floors" role="status">One moment…</p>}
    </div>
  );
}

/** True once something has been true for a moment, so that coming back to the page doesn't make things jump. */
function useLasting(now: boolean) {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!now) return setLasting(false);
    const timer = setTimeout(() => setLasting(true), 1_000);
    return () => clearTimeout(timer);
  }, [now]);
  return now && lasting;
}

/** Says where you are to whoever can't see it. */
export const Place = ({ children }: { children: ReactNode }) => <h1 className="sr-only" tabIndex={-1}>{children}</h1>;
