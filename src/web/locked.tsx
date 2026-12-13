import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./lib/api.ts";
import { access, keyFrom } from "./lib/access.ts";
import { Problem, useAction } from "./ui.tsx";

/** Whether this is the computer that compAIny runs on. */
const ON_THE_MAC = location.hostname === "127.0.0.1";

export const useLocked = () => useSyncExternalStore(access.subscribe, access.isLocked);

/** The building's locked front door. Covers the site while the key is missing or wrong. What's behind it stays as it was, typed text included. */
export function Locked() {
  const locked = useLocked();
  return locked ? <KeyScreen /> : null;
}

function KeyScreen() {
  const dialog = useRef<HTMLDialogElement>(null);
  const [text, setText] = useState("");
  const { busy, error, run } = useAction();

  useEffect(() => {
    const title = document.title;
    document.title = "Sign in · compAIny";
    dialog.current?.showModal();
    return () => void (document.title = title);
  }, []);

  return (
    <dialog
      ref={dialog}
      className="locked"
      aria-labelledby="locked"
      onCancel={(event) => event.preventDefault()}
      onClose={() => access.isLocked() && dialog.current?.showModal()}
    >
      <div className="front-door" aria-hidden="true"><i /><i /></div>
      <div className="taped">
        <h2 id="locked" tabIndex={-1} autoFocus>The front door is locked</h2>
        <p>This page doesn't have your key to compAIny, or the key has changed. It makes sure that only you can give orders, and not your agents or another program on your Mac.</p>
        {ON_THE_MAC ? (
          <>
            <p>In Terminal, go to the compAIny folder and run:</p>
            <pre><code>bun run open</code></pre>
          </>
        ) : (
          <>
            <p>On the Mac that runs compAIny:</p>
            <ol className="steps">
              <li>Open compAIny and click the entrance of the building.</li>
              <li>Under "Open on another device", choose "Show the link and code".</li>
              <li>Scan the code with this device's camera, or open the link here.</li>
            </ol>
          </>
        )}
        <p>If this page was already open, it carries on where you left off.</p>
        <form
          className="fields"
          onSubmit={(event) => {
            event.preventDefault();
            void run(async () => {
              const key = keyFrom(text);
              if (!key) throw new Error("That isn't a compAIny link. It ends in #key= and a long row of letters and numbers.");
              await api.tryKey(key);
              access.useKey(key);
            });
          }}
        >
          <label>
            {ON_THE_MAC ? "Or paste the link that compAIny printed when it started" : "Or paste the link here"}
            <input value={text} onChange={(event) => setText(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} required />
          </label>
          <Problem text={error} />
          <div className="buttons"><button className="ink" disabled={busy}>{busy ? "Checking…" : "Unlock"}</button></div>
        </form>
      </div>
    </dialog>
  );
}
