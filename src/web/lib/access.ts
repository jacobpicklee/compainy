// The owner's key: where this page keeps it, and whether it works. Not in a
// cookie, because those are shared with every other port on this computer.
import { KEY_PATTERN, KEY_PROTOCOL, SOCKET_PROTOCOL } from "../../shared/auth.ts";

const NAME = "compainy-key";
const listeners = new Set<() => void>();
let key: string | null = null;
let locked = false;

/** Finds the key in a whole link, or takes a bare key. */
export function keyFrom(text: string): string | null {
  const found = text.includes("#") ? new URLSearchParams(text.slice(text.indexOf("#") + 1)).get("key") : text;
  const tidy = found?.trim() ?? "";
  return KEY_PATTERN.test(tidy) ? tidy : null;
}

function set(nextKey: string | null, nextLocked: boolean) {
  if (nextKey === key && nextLocked === locked) return;
  [key, locked] = [nextKey, nextLocked];
  for (const listener of listeners) listener();
}

export const access = {
  key: () => key,
  isLocked: () => locked,
  subscribe: (listener: () => void) => {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
  useKey(next: string) {
    try {
      localStorage.setItem(NAME, next);
    } catch {
      // Storage is turned off. The key then lasts as long as this page.
    }
    set(next, false);
  },
  /** The server said yes or no to a request made with `used`. An answer about an older key means nothing. */
  answered(used: string | null, welcome: boolean) {
    if (used === key) set(key, !welcome);
  },
  socketProtocols: () => (key === null ? [SOCKET_PROTOCOL] : [SOCKET_PROTOCOL, KEY_PROTOCOL + key]),
};

/** Takes the key out of the address, and follows one that arrives later or in another tab. */
export function startAccess() {
  const fromLink = () => {
    if (!new URLSearchParams(location.hash.slice(1)).has("key")) return;
    const found = keyFrom(location.hash);
    history.replaceState(null, "", location.pathname + location.search);
    if (found) access.useKey(found);
  };
  try {
    key = localStorage.getItem(NAME);
  } catch {
    // See useKey.
  }
  fromLink();
  window.addEventListener("hashchange", fromLink);
  window.addEventListener("storage", (event) => {
    if (event.key === NAME && event.newValue) set(event.newValue, false);
  });
}
