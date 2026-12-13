import { useSyncExternalStore, type AnchorHTMLAttributes, type MouseEvent } from "react";

export type Route =
  | { page: "companies" }
  | { page: "company"; companyId: string }
  | { page: "company-settings"; companyId: string }
  | { page: "card"; companyId: string; number: number }
  | { page: "settings" }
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
  if (a === "companies" && companyId) {
    if (parts.length === 2) return { page: "company", companyId };
    if (parts.length === 3 && c === "settings") return { page: "company-settings", companyId };
    if (parts.length === 4 && c === "cards" && /^\d+$/.test(d ?? "")) return { page: "card", companyId, number: Number(d) };
  }
  return { page: "missing" };
}

export const urls = {
  company: (id: string) => `/companies/${encodeURIComponent(id)}`,
  companySettings: (id: string) => `/companies/${encodeURIComponent(id)}/settings`,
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

export function navigate(to: string) {
  if (to !== location.pathname) history.pushState(null, "", to);
  for (const listener of listeners) listener();
  window.scrollTo(0, 0);
}

export const usePath = () => useSyncExternalStore(onChange, () => location.pathname);

/** A real link, so it can be copied and opened in a new tab. */
export function Link({ to, onClick, ...rest }: AnchorHTMLAttributes<HTMLAnchorElement> & { to: string }) {
  const click = (event: MouseEvent<HTMLAnchorElement>) => {
    onClick?.(event);
    if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(to);
  };
  return <a href={to} onClick={click} {...rest} />;
}
