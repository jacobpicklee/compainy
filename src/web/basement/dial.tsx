// The dial on the wall, and the red button under it: how much the tech may do on his own.
import type { Mode } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { Near } from "../near/near.tsx";
import { Problem, useAction } from "../ui.tsx";
import { BACK, useBasement, type Close } from "./shared.tsx";

export const MODES: { id: Mode; name: string; short: string; what: string; turn: number }[] = [
  { id: "observe", name: "Observe", short: "Only looks and suggests.", what: "He looks and suggests, and does nothing by himself.", turn: -50 },
  { id: "assist", name: "Assist", short: "Follows your rules, asks for the rest.", what: "He does what a rule allows, and asks you for everything else.", turn: 0 },
  { id: "autopilot", name: "Autopilot", short: "Fixes small things that can be undone, then tells you.", what: "Small fixes that can be undone happen by themselves, and you hear about them. Bigger ones still wait for you.", turn: 50 },
];

/** Turning the dial, here or on the tech's computer, works at once. */
export function useMode() {
  const { live } = useBasement();
  const { busy, error, run } = useAction();
  const set = (change: { mode: Mode } | { paused: boolean }) =>
    run(async () => {
      await api.setMode(change);
      const { mode, paused } = live.getView().state!;
      live.put({ type: "basement.mode", mode, paused, ...change });
    });
  return { busy, error, set };
}

export function Dial({ close }: Close) {
  const { state: { mode, paused, tech } } = useBasement();
  const { busy, error, set } = useMode();
  const position = MODES.find(({ id }) => id === mode) ?? MODES[0]!;
  return (
    <Near kind="dialpanel" label="The dial" close={close} back={BACK} head={<h2>How much may {tech.name} do?</h2>}>
      <div className="fields">
        <div className="knob-row">
          <div className="knob" style={{ rotate: `${position.turn}deg` }} aria-hidden="true"><i /></div>
          <fieldset className="positions" disabled={busy}>
            <legend className="sr-only">Mode</legend>
            {MODES.map((one) => (
              <label key={one.id} className="check">
                <input type="radio" name="dial" checked={one.id === mode} onChange={() => set({ mode: one.id })} />
                <span><b>{one.name}</b> <span className="help">{one.short}</span></span>
              </label>
            ))}
          </fieldset>
        </div>
        <p className="help">Autopilot can only be turned on here, never from Discord. Whatever needs your password always waits for you.</p>
        <Problem text={error} />
        <div className="stop-row">
          <button type="button" className={paused ? "big-stop on" : "big-stop"} disabled={busy} onClick={() => set({ paused: !paused })}><span>{paused ? "Resume" : "Stop"}</span></button>
          <p>{paused ? `${tech.name} is paused: he still watches, but does nothing and answers nothing on his own.` : "The red button pauses everything at once. It also works from Discord with /pause."}</p>
        </div>
      </div>
    </Near>
  );
}
