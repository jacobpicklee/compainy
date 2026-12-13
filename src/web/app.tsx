import { createContext, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import type { Card, CompanySummary, EngineStatus, NeedsYou } from "../shared/types.ts";
import { access } from "./lib/access.ts";
import { api, ApiError } from "./lib/api.ts";
import { Live, type LiveDeps, type LiveView } from "./lib/live.ts";
import { Link, parsePath, urls, usePath, type Route } from "./lib/router.tsx";
import { needsOwner, type CompanyState } from "./lib/state.ts";
import { CardPage } from "./card.tsx";
import { CompaniesPage } from "./companies.tsx";
import { CompanyPage } from "./company.tsx";
import { Locked, useLocked } from "./locked.tsx";
import { CompanySettingsPage, SettingsPage } from "./settings.tsx";
import ICON from "./icon.svg";
import { count, formatWhen, Notice } from "./ui.tsx";

// ---- What every screen can use ---------------------------------------------

/** A card that waits for the owner, in any company. */
export interface Waiting {
  companyId: string;
  companyName: string;
  number: number;
  title: string;
  needsYou: NeedsYou;
}

interface AppData {
  status: EngineStatus | null;
  companies: CompanySummary[] | null;
  companiesError: string | null;
  reloadCompanies: () => void;
  waiting: Waiting[];
  live: Live;
  view: LiveView;
}

const AppContext = createContext<AppData | null>(null);
export const useApp = () => useContext(AppContext)!;

const waitingIn = (company: { id: string; name: string }, cards: Card[]): Waiting[] =>
  cards
    .filter(needsOwner)
    .sort((a, b) => a.number - b.number)
    .map((card) => ({ companyId: company.id, companyName: company.name, number: card.number, title: card.title, needsYou: card.needsYou! }));

const POLL = 5_000;
const DETAILS_MAX_AGE = 30_000;
/** A page that was hidden for longer than this may have lost its connection without noticing. */
const ASLEEP = 5_000;

/**
 * The company list has no events of its own, so ask for it every few seconds.
 * It only counts the cards that need the owner. To link straight to them, also
 * load the companies that have some, when something about them changed.
 */
function useCompanies(currentId: string | null) {
  const [companies, setCompanies] = useState<CompanySummary[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, { key: string; at: number; items: Waiting[] }>>({});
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
        const { cards } = await api.company(company.id);
        setDetails((all) => ({ ...all, [company.id]: { key, at: Date.now(), items: waitingIn(company, cards) } }));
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
    const here = view.state?.company ? waitingIn(view.state.company, Object.values(view.state.cards)) : [];
    const elsewhere = (companies ?? [])
      .filter(({ company, needsYou }) => needsYou > 0 && !(company.id === companyId && view.state))
      .flatMap(({ company }) => details[company.id]?.items ?? []);
    return [...here, ...elsewhere];
  }, [view.state, companies, details, companyId]);

  const data: AppData = { status, companies, companiesError: error, reloadCompanies: reload, waiting, live, view };
  return (
    <AppContext value={data}>
      <a className="skip" href="#main">Skip to the page</a>
      <Header route={route} />
      <main id="main" tabIndex={-1}>
        <Screen key={path} route={route} />
      </main>
      <Locked />
    </AppContext>
  );
}

function Screen({ route }: { route: Route }) {
  switch (route.page) {
    case "companies": return <CompaniesPage />;
    case "settings": return <SettingsPage />;
    case "company": return <WithCompany>{(state) => <CompanyPage state={state} />}</WithCompany>;
    case "company-settings": return <WithCompany>{(state) => <CompanySettingsPage state={state} />}</WithCompany>;
    case "card": return <WithCompany>{(state) => <CardPage state={state} number={route.number} />}</WithCompany>;
    case "missing": return <Missing title="There's nothing at this address" />;
  }
}

export const Missing = ({ title }: { title: string }) => (
  <>
    <PageTitle title="Not found" hidden />
    <Notice title={title}>
      <p>It may have been removed, or the link may be wrong.</p>
      <p><Link to="/">Go to your companies</Link></p>
    </Notice>
  </>
);

function WithCompany({ children }: { children: (state: CompanyState) => ReactNode }) {
  const { view, live } = useApp();
  if (view.state) return children(view.state);
  if (view.error?.missing) return <Missing title="That company isn't here" />;
  return (
    <>
      <PageTitle title="Company" hidden />
      {view.error ? (
        <Notice title="Couldn't open this company">
          <p role="alert">{view.error.text}</p>
          <p><button type="button" onClick={live.retryNow}>Try again</button></p>
        </Notice>
      ) : (
        <p className="loading" role="status">Opening the company…</p>
      )}
    </>
  );
}

const firstPath = location.pathname;
let moved = false;

/** The heading of a screen. Sets the tab's title and takes focus after following a link. */
export function PageTitle({ title, children, hidden }: { title: string; children?: ReactNode; hidden?: boolean }) {
  const { waiting } = useApp();
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    moved ||= location.pathname !== firstPath;
    if (moved) ref.current?.focus({ preventScroll: true });
  }, []);
  useEffect(() => {
    document.title = `${waiting.length ? `(${waiting.length}) Needs you · ` : ""}${title} · compAIny`;
  }, [title, waiting.length]);
  return <h1 ref={ref} tabIndex={-1} className={hidden ? "sr-only" : undefined}>{children ?? title}</h1>;
}

// ---- Top of every screen ---------------------------------------------------

const WHAT_TO_DO: Record<NeedsYou["reason"], string> = {
  question: "Answer",
  approval: "Review",
  failed: "Retry",
  stuck: "Help",
};

function Header({ route }: { route: Route }) {
  const { status, waiting, view, live } = useApp();
  const [all, setAll] = useState(false);
  const onThisCard = (item: Waiting) => route.page === "card" && route.companyId === item.companyId && route.number === item.number;
  const others = waiting.filter((item) => !onThisCard(item));
  const shown = all ? others : others.slice(0, 2);
  const first = others[0] ?? waiting[0];
  const pause = status?.usagePause;
  const lost = useLasting(view.link === "lost");

  return (
    <>
      <header className="top">
        <Link to="/" className="wordmark" aria-label="compAIny, your companies">
          <img src={ICON} alt="" width="30" height="30" />
          <span aria-hidden="true">comp<b>AI</b>ny</span>
        </Link>
        <p className="engine">
          {status?.fake && <span>Practice mode</span>}
          {status && <span>{status.runningTurns ? `${status.runningTurns} working` : "Nobody working"}{status.queuedJobs > 0 && `, ${status.queuedJobs} waiting`}</span>}
        </p>
        {first && (
          <Link to={urls.card(first.companyId, first.number)} className="needs-count">
            <Flag /> {count(waiting.length, "needs", "need")} you
          </Link>
        )}
        <Link to="/settings" aria-current={route.page === "settings" ? "page" : undefined}>Settings</Link>
      </header>

      <p className="sr-only" role="status">{waiting.length > 0 && `${count(waiting.length, "card needs", "cards need")} you`}</p>

      {lost && (
        <div className="strip lost" role="status">
          <p><strong>Connection lost.</strong> What you see may be out of date. Trying to reconnect…</p>
          <button type="button" onClick={live.retryNow}>Try now</button>
        </div>
      )}
      {pause && (
        <div className="strip held" role="status">
          <p>
            <strong>New work is on hold{pause.until ? ` until ${formatWhen(pause.until)}` : ""}.</strong> {pause.reason.replace(/\.$/, "")}. Work starts again by itself when the limit resets.{" "}
            <Link to="/settings">See plan limits</Link>
          </p>
        </div>
      )}
      {others.length > 0 && (
        <nav className="needs" aria-label="Cards that need you">
          {shown.map((item) => (
            <Link key={`${item.companyId}/${item.number}`} to={urls.card(item.companyId, item.number)}>
              <Flag />
              <span className="needs-text">
                <strong>{item.title}</strong>
                <span>{item.needsYou.text} · {item.companyName}</span>
              </span>
              <span className="needs-do">{item.needsYou.reason === "stuck" && !item.needsYou.messageId ? "See why" : WHAT_TO_DO[item.needsYou.reason]}</span>
            </Link>
          ))}
          {others.length > 2 && (
            <button type="button" aria-expanded={all} onClick={() => setAll(!all)}>
              {all ? "Show fewer" : `${count(others.length - 2, "more needs", "more need")} you`}
            </button>
          )}
        </nav>
      )}
    </>
  );
}

/** True once something has been true for a moment, so that coming back to the page doesn't make it jump. */
function useLasting(now: boolean) {
  const [lasting, setLasting] = useState(false);
  useEffect(() => {
    if (!now) return setLasting(false);
    const timer = setTimeout(() => setLasting(true), 1_000);
    return () => clearTimeout(timer);
  }, [now]);
  return now && lasting;
}

export const Flag = () => (
  <svg className="flag" viewBox="0 0 8 10" width="16" height="20" shapeRendering="crispEdges" fill="currentColor" aria-hidden="true">
    <path d="M0 0h1v10H0zM2 0h4v1h2v4H6v-1H2z" />
  </svg>
);
