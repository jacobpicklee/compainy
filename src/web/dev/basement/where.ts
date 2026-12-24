// Where you are in the mockup. The address is a plain name in the hash, since the artifact's own
// address passes nothing else along: #street (or nothing), #basement, #basement-<thing>.
import { useSyncExternalStore } from "react";

/** Everything in the basement that does something. The words are what a screen reader says. */
export const THINGS = {
  computer: "The tech's computer: how the Mac is doing, and the settings",
  racks: "The server racks: CPU and GPU",
  tank: "The water tank: memory",
  bucket: "The bucket under the tank: swap",
  shelves: "The shelves of boxes: disk space",
  tube: "The tube along the ceiling: network",
  thermometer: "The thermometer and the air conditioner: heat",
  self: "The little server under the desk: compAIny itself",
  tech: "The tech",
  printer: "The printer: everything the tech did",
  orders: "Work orders that wait for you",
  switchboard: "The switchboard: programs that are running",
  junk: "The junk corner: space you can free",
  cage: "The cage: what was put away",
  cabinet: "The parts cabinet: what's in this Mac",
  breakers: "The breaker box: what starts with the Mac",
  locks: "The padlocks: security settings",
  patch: "The patch panel: listening ports",
  cables: "The cables up to the floors: what's protected",
  runbook: "The runbook: rules",
  logbook: "The logbook: every step, with undo",
  dial: "The dial: how much the tech may do on his own",
  stop: "The emergency stop: pause the tech",
  lift: "The elevator",
} as const;
export type Thing = keyof typeof THINGS;

export type Where = { place: "street" } | { place: "basement"; thing: Thing | null };
type To = Thing | "basement" | "street";

export const address = (to: To) => (to === "street" || to === "basement" ? `#${to}` : `#basement-${to}`);

function parse(hash: string): Where {
  const name = hash.slice(1);
  if (name === "basement") return { place: "basement", thing: null };
  if (!name.startsWith("basement-")) return { place: "street" };
  const thing = name.slice("basement-".length);
  return { place: "basement", thing: thing in THINGS ? (thing as Thing) : null };
}

const onHash = (changed: () => void) => {
  addEventListener("hashchange", changed);
  return () => removeEventListener("hashchange", changed);
};
export const useWhere = () => parse(useSyncExternalStore(onHash, () => location.hash));
export const go = (to: To) => void (location.hash = address(to));
