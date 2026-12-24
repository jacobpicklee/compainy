// Everything in the basement that does something, and what it's called.
import type { SeriesId } from "../../shared/basement.ts";
import type { CellarThing } from "../lib/router.tsx";

/** What can be pressed in the room: everything that's held close, and the red button. The GPU shares the racks. */
export type Thing = Exclude<CellarThing, "gpu"> | "stop";

/** What a screen reader says. */
export const THINGS: Record<Thing, string> = {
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
  runbook: "The runbook: rules, and the tech's notebook",
  logbook: "The logbook: every step, with undo",
  dial: "The dial: how much the tech may do on his own",
  stop: "The emergency stop: pause the tech",
  lift: "The elevator, to the street and the floors",
};

/** Short names, shown when the pointer is on something. */
export const NAMES: Partial<Record<Thing, string>> = {
  racks: "Server racks", tank: "Memory tank", bucket: "Swap bucket", shelves: "Disk shelves", tube: "Network tube",
  thermometer: "Heat", self: "compAIny itself", printer: "The printer", orders: "Work orders", switchboard: "Switchboard", junk: "Junk corner",
  cage: "The cage", cabinet: "Parts cabinet", breakers: "Breaker box", locks: "Padlocks", patch: "Patch panel", cables: "Cables to the floors",
  runbook: "Runbook", logbook: "Logbook", dial: "Autonomy dial", stop: "Emergency stop", lift: "Elevator",
};

/** What in the room shows each series. Its history opens there. */
export const THING_OF: Record<SeriesId, CellarThing> = {
  cpu: "racks", memory: "tank", swap: "bucket", disk: "shelves", network: "tube", gpu: "gpu", thermal: "thermometer", self: "self",
};
export const seriesOf = (thing: CellarThing) => (Object.keys(THING_OF) as SeriesId[]).find((series) => THING_OF[series] === thing);
