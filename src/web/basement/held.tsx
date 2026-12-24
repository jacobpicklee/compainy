// Everything in the basement, held close. Each is something from the room: the tech's
// computer, an oscilloscope, a clipboard, the switchboard, a binder, the logbook.
import { Lift } from "../near/lift.tsx";
import type { CellarThing } from "../lib/router.tsx";
import { Breakers } from "./breakers.tsx";
import { Cabinet, Locks, Patch } from "./cabinet.tsx";
import { Cables } from "./cables.tsx";
import { Computer } from "./computer.tsx";
import { Dial } from "./dial.tsx";
import { History } from "./history.tsx";
import { Junk } from "./junk.tsx";
import { Logbook } from "./logbook.tsx";
import { Orders } from "./orders.tsx";
import { Printer } from "./printer.tsx";
import { Runbook } from "./runbook.tsx";
import { BACK } from "./shared.tsx";
import { Switchboard } from "./switchboard.tsx";
import { Talk } from "./talk.tsx";
import { seriesOf } from "./things.ts";

export function Held({ thing, close }: { thing: CellarThing; close(): void }) {
  const series = seriesOf(thing);
  if (series) return <History series={series} close={close} />;
  switch (thing) {
    case "computer": return <Computer close={close} />;
    case "tech": return <Talk close={close} />;
    case "printer": return <Printer close={close} />;
    case "orders": return <Orders close={close} />;
    case "switchboard": return <Switchboard close={close} />;
    // One corner with two sides, so that going between them doesn't put it down.
    case "junk": case "cage": return <Junk side={thing} close={close} />;
    case "cabinet": return <Cabinet close={close} />;
    case "breakers": return <Breakers close={close} />;
    case "locks": return <Locks close={close} />;
    case "patch": return <Patch close={close} />;
    case "cables": return <Cables close={close} />;
    case "runbook": return <Runbook close={close} />;
    case "logbook": return <Logbook close={close} />;
    case "dial": return <Dial close={close} />;
    case "lift": return <Lift here="basement" close={close} back={BACK} />;
    default: return null;
  }
}
