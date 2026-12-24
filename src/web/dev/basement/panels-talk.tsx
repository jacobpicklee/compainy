// The tech, standing right in front of you. The conversation is the same one as on Discord.
import { useLayoutEffect, useRef, useState, type KeyboardEvent } from "react";
import { person, type Look } from "../../office/art/art.ts";
import { Near, PutBack, Scroll } from "../../near/near.tsx";
import { dressed } from "../../office/christmas.ts";
import { TECH_LOOK } from "./art.ts";
import { useChristmas } from "./room.tsx";
import { clock, Meter, note, useTyping, type Close } from "./panels-shared.tsx";
import { update, useBasement, type Said } from "./sample.ts";

function Big({ look }: { look: Look }) {
  const ref = useRef<HTMLCanvasElement>(null);
  const { picture } = person(look, "standing");
  const [w, h] = [picture.width, 46];
  useLayoutEffect(() => {
    const pen = ref.current!.getContext("2d")!;
    pen.clearRect(0, 0, w, h);
    pen.drawImage(picture, 0, 0);
  }, [picture, w, h]);
  return <canvas ref={ref} className="face" width={w} height={h} style={{ width: w * 6, height: h * 6 }} aria-hidden="true" />;
}

/** What he says back, in the mockup. */
function answer(text: string): string {
  const said = text.toLowerCase();
  if (/slow|lag|fan|hot/.test(said)) return "Nothing's struggling right now: the CPU is low, memory pressure is normal and it's cool down here. If it felt slow a minute ago, it was probably Kitty's build, which took 2.6 GB for a while. I can't stop that one: it's one of compAIny's own.";
  if (/disk|space|full|storage/.test(said)) return "You have 100 GB free. The biggest things you could let go are in the junk corner: The Sims 4 packs (31 GB) and Steam's games (11 GB). I won't touch those without you picking them.";
  if (/memory|ram|swap/.test(said)) return "11.6 of 16 GB is in use and pressure is normal. Steam, Spotify and Discord have been idle for hours; I put a work order for them on the help desk.";
  if (/nord|ea|origin|helper|root/.test(said)) return "Two helpers from apps that are gone still run as root: NordVPN's and EA Origin's. EA's listens on a socket any program can write to. I wrote a work order to cage NordVPN's; it needs your password, so only here.";
  return "Got it. I looked at the racks, the tank and the shelves, and nothing needs you right now. If something should change, I'll write a work order and bring it to the help desk.";
}

export function Tech({ close }: Close) {
  const data = useBasement();
  const { tech, chat } = data;
  const christmas = useChristmas();
  const [text, setText] = useState("");
  const typing = useTyping();
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [chat.length, typing.text]);

  const send = () => {
    const words = text.trim();
    if (!words) return;
    setText("");
    const mine: Said = { id: `c-${Date.now()}`, from: "you", text: words, at: clock(), via: "basement" };
    update((now) => ({ chat: [...now.chat, mine], tech: { ...now.tech, state: "thinking", doing: "Thinking about what you asked" } }));
    note({ who: "you", kind: "said", text: words });
    setTimeout(() => {
      typing.start(answer(words), (full) => {
        update((now) => ({ chat: [...now.chat, { id: `c-${Date.now()}`, from: "tech", text: full, at: clock() }], tech: { ...now.tech, state: "idle", doing: "Watching the racks" } }));
        note({ who: "tech", kind: "said", text: full.length > 70 ? `${full.slice(0, 68)}…` : full });
      });
    }, 700);
  };
  const hangUp = () => {
    const said = typing.cut();
    if (said === null) return;
    update((now) => ({ chat: [...now.chat, { id: `c-${Date.now()}`, from: "tech", text: `${said}… (you hung up)`, at: clock() }], tech: { ...now.tech, state: "idle", doing: "Watching the racks" } }));
    note({ who: "you", kind: "done", text: "Hung up on the tech", result: "He stopped" });
  };
  const startOver = () => {
    typing.cut();
    update(() => ({ chat: [] }));
    note({ who: "you", kind: "done", text: "Started a new conversation with the tech" });
  };
  const onKey = (event: KeyboardEvent<HTMLTextAreaElement>) => {
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault();
      send();
    }
  };

  return (
    <Near kind="talk" label={`Talking to ${tech.name}`} close={close} talking>
      <div className="talker"><Big look={christmas ? dressed(TECH_LOOK, "pm") : TECH_LOOK} /></div>
      <div className="words tech-words">
        <div className="head"><h2>{tech.name} <span>Tech support</span></h2><PutBack close={close} label="Back to the basement" /></div>
        <Scroll className="body" label={`What ${tech.name} says`}>
          <p className="help">{tech.doing}. This is the same conversation as in #tech-support on Discord.</p>
          <div className="conversation discuss">
            {chat.length === 0 && typing.text === null ? <p className="help">A new conversation. Ask him anything about this Mac.</p> : (
              <ol ref={list} tabIndex={0} aria-label="What was said" aria-live="polite">
                {chat.map((said) => (
                  <li key={said.id} className={said.from === "you" ? "mine" : undefined}>
                    <p className="message-head"><span className="who">{said.from === "you" ? "You" : tech.name}</span><time>{said.at}</time>{said.via === "discord" && <span className="via">on Discord</span>}</p>
                    <p>{said.text}</p>
                  </li>
                ))}
                {typing.text !== null && (
                  <li>
                    <p className="message-head"><span className="who">{tech.name}</span><span>typing…</span></p>
                    <p>{typing.text}<i className="caret" aria-hidden="true" /></p>
                  </li>
                )}
              </ol>
            )}
            <form className="fields" onSubmit={(event) => { event.preventDefault(); send(); }}>
              <textarea aria-label={`Message to ${tech.name}`} placeholder={chat.length ? undefined : "Why is my Mac slow? What's using my disk?"} value={text} rows={2} onChange={(event) => setText(event.target.value)} onKeyDown={onKey} />
              <div className="buttons">
                <button className="ink" disabled={!text.trim() || typing.text !== null}>Ask</button>
                {typing.text !== null && <button type="button" className="plain" onClick={hangUp}>Hang up</button>}
                <button type="button" className="quiet" onClick={startOver}>Start over</button>
              </div>
            </form>
            <div className="usage">
              <p className="row-between help"><span>Your plan's 5-hour window</span><span>{Math.round(tech.usage * 100)}% used</span></p>
              <Meter share={tech.usage} label="5-hour window" />
            </div>
          </div>
        </Scroll>
      </div>
    </Near>
  );
}
