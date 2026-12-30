import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

/** What you can look at closely in an office, besides its people, its cards and the computer. */
const THINGS = ["board", "tray", "lift", "shelf", "news"] as const;
export type Thing = (typeof THINGS)[number];

/** And in the basement. The room's red button isn't one of them, because it does something at once. */
const CELLAR_THINGS = [
  "computer", "racks", "gpu", "tank", "bucket", "shelves", "tube", "thermometer", "self", "tech", "printer", "orders", "switchboard", "junk", "cage", "cabinet",
  "breakers", "locks", "patch", "cables", "runbook", "logbook", "dial", "lift",
] as const;
export type CellarThing = (typeof CELLAR_THINGS)[number];

/** And in the suite on the top floor. Sending a card is one too, but it may name a company. */
const SUITE_THINGS = ["tray", "mirror", "lease", "lift"] as const;
export type SuiteThing = (typeof SUITE_THINGS)[number];

export type Route =
  | { page: "companies" }
  | { page: "new-company" }
  | { page: "company"; companyId: string }
  | { page: "thing"; companyId: string; thing: Thing }
  | { page: "person"; companyId: string; agentId: string }
  | { page: "company-settings"; companyId: string }
  | { page: "card"; companyId: string; number: number }
  | { page: "settings" }
  | { page: "basement"; thing: CellarThing | null }
  | { page: "suite"; thing: SuiteThing | "send" | null; to?: string }
  | { page: "missing" };

export function parsePath(path: string): Route {
  let parts: string[];
  try {
    parts = path.split("/").filter(Boolean).map(decodeURIComponent);
  } catch {
    return { page: "missing" };
  }
  const [a, companyId, c, d] = parts;
  if (a === undefined) return { page: "companies" };
  if (a === "settings" && parts.length === 1) return { page: "settings" };
  if (a === "new" && parts.length === 1) return { page: "new-company" };
  if (a === "basement" && parts.length <= 2) {
    const thing = CELLAR_THINGS.find((thing) => thing === parts[1]);
    if (thing || parts.length === 1) return { page: "basement", thing: thing ?? null };
  }
  if (a === "suite") {
    if (parts.length === 1) return { page: "suite", thing: null };
    const thing = SUITE_THINGS.find((thing) => thing === parts[1]);
    if (thing && parts.length === 2) return { page: "suite", thing };
    if (parts[1] === "send" && parts.length <= 3) return { page: "suite", thing: "send", ...(c !== undefined && { to: c }) };
  }
  if (a === "companies" && companyId) {
    const thing = THINGS.find((thing) => thing === c);
    if (parts.length === 3 && thing) return { page: "thing", companyId, thing };
    if (parts.length === 4 && c === "people" && d) return { page: "person", companyId, agentId: d };
    if (parts.length === 2) return { page: "company", companyId };
    if (parts.length === 3 && c === "settings") return { page: "company-settings", companyId };
    if (parts.length === 4 && c === "cards" && /^\d+$/.test(d ?? "")) return { page: "card", companyId, number: Number(d) };
  }
  return { page: "missing" };
}

export const urls = {
  basement: (thing?: CellarThing) => (thing ? `/basement/${thing}` : "/basement"),
  suite: (thing?: SuiteThing) => (thing ? `/suite/${thing}` : "/suite"),
  /** A card for this company, or for whichever the owner picks. */
  send: (id?: string) => (id ? `/suite/send/${encodeURIComponent(id)}` : "/suite/send"),
  company: (id: string) => `/companies/${encodeURIComponent(id)}`,
  companySettings: (id: string) => `/companies/${encodeURIComponent(id)}/settings`,
  thing: (id: string, thing: Thing) => `/companies/${encodeURIComponent(id)}/${thing}`,
  person: (id: string, agentId: string) => `/companies/${encodeURIComponent(id)}/people/${encodeURIComponent(agentId)}`,
  card: (id: string, number: number) => `/companies/${encodeURIComponent(id)}/cards/${number}`,
};

const listeners = new Set<() => void>();
const onChange = (listener: () => void) => {
  listeners.add(listener);
  window.addEventListener("popstate", listener);
  return () => {
    listeners.delete(listener);
    window.removeEventListener("popstate", listener);
  };
};

export function navigate(to: string, { replace = false } = {}) {
  if (to !== location.pathname) {
    if (replace) history.replaceState(history.state, "", to);
    else history.pushState({ from: location.pathname }, "", to);
  }
  for (const listener of listeners) listener();
}

/** The address that led to this one, if it was on this site. */
export const cameFrom = (): string | null => (history.state as { from?: string } | null)?.from ?? null;

/** Goes back to `to`, the same way as the browser's back button when that leads there. */
export function leave(to: string) {
  if (cameFrom() === to) history.back();
  else navigate(to, { replace: true });
}

export const usePath = () => useSyncExternalStore(onChange, () => location.pathname);

/** A real link, so it can be copied and opened in a new tab. */
export function Link({ to, replace, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string; replace?: boolean }) {
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to, { replace });
  };
  return <a href={to} onClick={click} {...rest} />;
}
