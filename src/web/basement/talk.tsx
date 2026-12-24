// The tech, standing right in front of you. The conversation is the same one as on Discord.
import { useLayoutEffect, useRef } from "react";
import { useApp } from "../app.tsx";
import { basement as api } from "../lib/api.ts";
import { techOf } from "../lib/basement.ts";
import { Near, PutBack, Scroll } from "../near/near.tsx";
import { Meter } from "../near/plan.tsx";
import { person, type Look } from "../office/art/art.ts";
import { dressed } from "../office/christmas.ts";
import { Ago, Problem, Prose, sendOnEnter, useAction, useDraft, useHour } from "../ui.tsx";
import { TECH_LOOK } from "./art.ts";
import { BACK, useBasement, type Close } from "./shared.tsx";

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

export function Talk({ close }: Close) {
  const { state, live } = useBasement();
  const { status } = useApp();
  const { christmas } = useHour(status?.settings.christmas);
  const { chat, paused, discord } = state;
  const tech = techOf(state);
  const [text, setText] = useDraft("basement.say");
  const saying = useAction(), stopping = useAction(), starting = useAction();
  const last = chat.at(-1);
  const busy = tech.state === "thinking" || tech.state === "acting";
  const list = useRef<HTMLOListElement>(null);
  useLayoutEffect(() => {
    if (list.current) list.current.scrollTop = list.current.scrollHeight;
  }, [last?.id, busy]);
  return (
    <Near kind="talk" label={`Talking to ${tech.name}`} close={close} talking>
      <div className="talker"><Big look={christmas ? dressed(TECH_LOOK, "pm") : TECH_LOOK} /></div>
      <div className="words tech-words">
        <div className="head"><h2>{tech.name} <span>Tech support</span></h2><PutBack close={close} label={BACK} /></div>
        <Scroll className="body" label={`What ${tech.name} says`}>
          <p className="help">{tech.doing.replace(/\.$/, "")}.{discord && ` This is the same conversation as in #${discord.channel.replace(/^#/, "")} on Discord.`}</p>
          <div className="conversation discuss">
            {!last && !busy ? <p className="help">A new conversation. Ask him anything about this Mac.</p> : (
              <ol ref={list} tabIndex={0} aria-label="What was said" aria-live="polite">
                {chat.map((said) => (
                  <li key={said.id} className={said.from === "you" ? "mine" : undefined}>
                    <p className="message-head"><span className="who">{said.from === "you" ? "You" : tech.name}</span><Ago at={said.at} />{said.via === "discord" && <span className="via">on Discord</span>}</p>
                    <Prose text={said.text} />
                  </li>
                ))}
                {busy && <li><p className="message-head"><span className="who">{tech.name}</span></p><p>{tech.doing}<i className="caret" aria-hidden="true" /></p></li>}
              </ol>
            )}
            <form
              className="fields"
              onSubmit={(event) => {
                event.preventDefault();
                void saying.run(async () => {
                  live.put({ type: "basement.said", said: await api.say(text.trim()) });
                  setText("");
                });
              }}
            >
              <textarea aria-label={`Message to ${tech.name}`} placeholder={last ? undefined : "Why is my Mac slow? What's using my disk?"} value={text} rows={2} required onChange={(event) => setText(event.target.value)} onKeyDown={sendOnEnter} />
              {paused && <p className="help">He's paused, so he won't answer until you press the green button on the wall.</p>}
              <Problem text={saying.error ?? stopping.error ?? starting.error} />
              <div className="buttons">
                <button className="ink" disabled={saying.busy || !text.trim()}>{saying.busy ? "Asking…" : "Ask"}</button>
                {busy && <button type="button" className="plain" disabled={stopping.busy} onClick={() => stopping.run(async () => void (await api.stop()))}>Hang up</button>}
                {last && (
                  <button
                    type="button" className="quiet" disabled={starting.busy}
                    onClick={() => starting.run(async () => { await api.startOver(); live.put({ type: "basement.newConversation" }); })}
                  >Start over</button>
                )}
              </div>
            </form>
            {tech.usage !== null && (
              <div className="usage">
                <p className="row-between help"><span>Your plan's 5-hour window</span><span>{Math.round(tech.usage * 100)}% used</span></p>
                <Meter share={tech.usage} label="5-hour window" />
              </div>
            )}
          </div>
        </Scroll>
      </div>
    </Near>
  );
}
