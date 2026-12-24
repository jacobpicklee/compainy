// Everything in the basement, held close. Each is something from the room: the tech's
// computer, an oscilloscope, a clipboard, the switchboard, a binder, the logbook.
import type { Thing } from "./where.ts";
import { Breakers, Cabinet, Cables, Dial, Junk, Lift, Locks, Patch, Switchboard } from "./panels-gear.tsx";
import { Logbook, Orders, Printer, Runbook } from "./panels-paper.tsx";
import { Computer, History } from "./panels-screen.tsx";
import { SERIES_OF } from "./panels-shared.tsx";
import { Tech } from "./panels-talk.tsx";

export function Held({ thing, close }: { thing: Thing; close(): void }) {
  switch (thing) {
    case "computer": return <Computer close={close} />;
    case "racks": case "tank": case "bucket": case "shelves": case "tube": case "thermometer": case "self":
      return <History key={thing} first={SERIES_OF[thing]!} close={close} />;
    case "tech": return <Tech close={close} />;
    case "printer": return <Printer close={close} />;
    case "orders": return <Orders close={close} />;
    case "switchboard": return <Switchboard close={close} />;
    case "junk": return <Junk key="junk" close={close} />;
    case "cage": return <Junk key="cage" close={close} cage />;
    case "cabinet": return <Cabinet close={close} />;
    case "breakers": return <Breakers close={close} />;
    case "locks": return <Locks close={close} />;
    case "patch": return <Patch close={close} />;
    case "cables": return <Cables close={close} />;
    case "runbook": return <Runbook close={close} />;
    case "logbook": return <Logbook close={close} />;
    case "dial": return <Dial close={close} />;
    case "lift": return <Lift close={close} />;
    case "stop": return null;
  }
}
