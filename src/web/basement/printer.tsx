// The printout: what the tech and the basement did, as it happened.
import { useLayoutEffect, useRef, useState } from "react";
import type { Happening } from "../../shared/basement.ts";
import { HAPPENED } from "../lib/basement-text.ts";
import { Near } from "../near/near.tsx";
import { formatWhen } from "../ui.tsx";
import { BACK, useBasement, type Close } from "./shared.tsx";

const WHO = { tech: "The tech", you: "You", discord: "Discord", basement: "The basement" };
/** What the owner did on Discord is printed as Discord's, because it happened there. */
const from = ({ who, via }: Happening): keyof typeof WHO => (who === "you" && via === "discord" ? "discord" : who);

export function Printer({ close }: Close) {
  const { state: { happenings, tech } } = useBasement();
  const [who, setWho] = useState<keyof typeof WHO | "all">("all");
  const shown = happenings.filter((happening) => who === "all" || from(happening) === who);
  // The newest is at the bottom, and stays in sight unless the owner scrolled up to read.
  const paper = useRef<HTMLOListElement>(null);
  const reading = useRef(false);
  const last = shown.at(-1)?.id;
  useLayoutEffect(() => {
    const box = paper.current!.closest(".scroll")!;
    if (!reading.current) box.scrollTop = box.scrollHeight;
    const onScroll = () => void (reading.current = box.scrollHeight - box.scrollTop - box.clientHeight > 40);
    box.addEventListener("scroll", onScroll);
    return () => box.removeEventListener("scroll", onScroll);
  }, [last]);
  return (
    <Near
      kind="tractor" label="The printout" close={close} back={BACK}
      head={
        <>
          <h2>The printout</h2>
          <p className="help">Every step {tech.name} and the basement took, as it happened. Newest at the bottom, like real paper.</p>
          <div className="filter" role="group" aria-label="Whose steps">
            {(["all", "tech", "you", "discord", "basement"] as const).map((one) => (
              <button key={one} type="button" aria-pressed={who === one} onClick={() => { reading.current = false; setWho(one); }}>{one === "all" ? "Everyone" : WHO[one]}</button>
            ))}
          </div>
        </>
      }
    >
      <ol ref={paper} className="printout">
        {shown.length === 0 && <li className="blank">Nothing printed yet.</li>}
        {shown.map((happening) => (
          <li key={happening.id} data-kind={happening.kind}>
            <time dateTime={new Date(happening.at).toISOString()}>{formatWhen(happening.at)}</time>
            <span className="printed-who">{WHO[from(happening)]} · {HAPPENED[happening.kind]}</span>
            <span className="printed-what">{happening.kind === "tool" ? <code>{happening.text}</code> : happening.text}</span>
            {happening.result && <span className="printed-result">→ {happening.result}</span>}
          </li>
        ))}
      </ol>
    </Near>
  );
}
