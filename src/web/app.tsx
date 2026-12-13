// The building. The address says where the owner is: on the street, or in a company's
// office, with or without something held close. The lift's doors shut on the way.
import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Card, CompanySummary, EngineStatus } from "../shared/types.ts";
import { Confetti } from "./confetti.tsx";
import { Front } from "./front.tsx";
import { access } from "./lib/access.ts";
import { api, ApiError } from "./lib/api.ts";
import { Live, type LiveDeps, type LiveView } from "./lib/live.ts";
import { navigate, parsePath, usePath, type Route } from "./lib/router.tsx";
import { isWaiting, noticesFor, visitorFor, type Notice } from "./lib/room.ts";
import { fromSnapshot, type CompanyState } from "./lib/state.ts";
import { count } from "./lib/text.ts";
import { Locked, useLocked } from "./locked.tsx";
import { useStill } from "./office/stage.ts";
import { Office } from "./office.tsx";
import { formatWhen } from "./ui.tsx";

// ---- What everything can use -----------------------------------------------

interface AppData {
  status: EngineStatus | null;
  companies: CompanySummary[] | null;
  reloadCompanies: () => void;
  /** Who waits for the owner in each company, by company id. */
  waiting: Record<string, Waiting>;
  live: Live;
  /** Signs that hang everywhere. */
  notices: Notice[];
  celebrate: () => void;
}
interface Waiting {
  cards: number;
  agentIds: string[];
}

const AppContext = createContext<AppData | null>(null);
export const useApp = () => useContext(AppContext)!;

function waitingIn(state: Pick<CompanyState, "cards" | "agents" | "messages" | "turns">): Waiting {
  const cards = Object.values(state.cards).filter(isWaiting);
  return { cards: cards.length, agentIds: cards.flatMap((card: Card) => visitorFor(card, state)?.id ?? []) };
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

export function App() {
  const path = usePath();
  const route = useMemo(() => parsePath(path), [path]);
  const companyId = "companyId" in route ? route.companyId : null;
  const [status, setStatus] = useState<EngineStatus | null>(null);
  const { companies, error, details, reload } = useCompanies(companyId);
  const [party, setParty] = useState(0);

  const live = useMemo(() => {
    const deps: LiveDeps = {
      fetchSnapshot: api.company,
      fetchHistory: api.history,
      fetchStatus: api.status,
      openSocket: () => new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`, access.socketProtocols()),
      onStatus: setStatus,
      isMissing: (problem) => problem instanceof ApiError && problem.status === 404,
    };
    return new Live(companyId, deps);
  }, [companyId]);
  const view = useSyncExternalStore(live.subscribe, live.getView);

  useEffect(() => {
    live.start();
    const wake = () => {
      live.wake();
      void reload();
    };
    let hiddenAt = Date.now();
    const onVisibility = () => {
      if (document.visibilityState === "hidden") hiddenAt = Date.now();
      else if (Date.now() - hiddenAt > ASLEEP) wake();
      else live.retryNow();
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
    };
  }, [live, reload]);

  const locked = useLocked();
  useEffect(() => {
    if (locked) return;
    live.retryNow();
    void reload();
  }, [locked, live, reload]);

  const waiting = useMemo(() => {
    const all: Record<string, Waiting> = {};
    for (const { company, needsYou } of companies ?? []) if (needsYou > 0 && details[company.id]) all[company.id] = details[company.id]!;
    if (companyId && view.state) all[companyId] = waitingIn(view.state);
    return all;
  }, [view.state, companies, details, companyId]);

  const lost = useLasting(view.link === "lost");
  const notices = useMemo(() => noticesFor({ lost, pause: status?.usagePause ?? null, when: formatWhen }), [lost, status?.usagePause]);
  const reloadCompanies = () => void reload();
  const data: AppData = { status, companies, reloadCompanies, waiting, live, notices, celebrate: () => setParty((n) => n + 1) };

  const people = Object.values(waiting).reduce((sum, { cards }) => sum + cards, 0);
  const title = titleOf(route, view);
  useEffect(() => {
    document.title = `${people ? `(${people}) Needs you · ` : ""}${title ? `${title} · ` : ""}compAIny`;
  }, [title, people]);

  const trouble =
    route.page === "missing" ? { title: "There's nothing at this address", body: "It may have moved, or the link may be wrong." }
    : companyId && view.error?.missing ? { title: "This floor is empty", body: "The company you're looking for isn't here." }
    : companyId && !view.state && view.error ? { title: "The door is stuck", body: view.error.text, retry: live.retryNow }
    : !companyId && !companies && error ? { title: "The building is closed", body: error, retry: reloadCompanies }
    : null;
  return (
    <AppContext value={data}>
      <Journey
        to={route.page === "missing" ? "nowhere" : (companyId ?? "street")}
        ready={companyId ? view.state !== null : companies !== null}
        trouble={trouble}
        route={route} state={view.state}
      />
      {party > 0 && <Confetti key={party} />}
      <div className="sr-only" role="status">
        {notices.map(({ kind, long }) => <p key={kind}>{long}</p>)}
        {people > 0 && <p>{count(people, "card needs", "cards need")} you</p>}
      </div>
      <Locked />
    </AppContext>
  );
}

function titleOf(route: Route, { state }: LiveView): string {
  if (route.page === "settings") return "Front desk";
  if (route.page === "new-company") return "New company";
  if (route.page === "missing") return "Not found";
  const card = route.page === "card" && Object.values(state?.cards ?? {}).find(({ number }) => number === route.number);
  return [card && card.title, state?.company?.name].filter(Boolean).join(" · ");
}

// ---- Going from one place to another ---------------------------------------

/** "street", "nowhere" or a company's id. */
type Place = string;
interface Trouble {
  title: string;
  body: string;
  retry?: () => void;
}

/** Shows the place you were in until the doors have shut, and the new one once there's something to see. */
function Journey({ to, ready, trouble, route, state }: { to: Place; ready: boolean; trouble: Trouble | null; route: Route; state: CompanyState | null }) {
  const still = useStill();
  const [shown, setShown] = useState(to);
  const [shut, setShut] = useState(to !== "street");
  const there = shown === to;
  // The office that's being left keeps what it had.
  const last = useRef(state);
  if (there) last.current = state;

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
      {shown === "street" ? <Front route={here} entering={there ? null : to} /> : last.current?.company && <Office key={shown} route={here} state={last.current} />}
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
