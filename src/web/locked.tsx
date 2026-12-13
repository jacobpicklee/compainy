import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api } from "./lib/api.ts";
import { access, keyFrom } from "./lib/access.ts";
import { Problem, useAction } from "./ui.tsx";

export const useLocked = () => useSyncExternalStore(access.subscribe, access.isLocked);

/** Covers the site while the key is missing or wrong. What's behind it stays as it was, typed text included. */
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
      <div className="box">
        <h2 id="locked" tabIndex={-1} autoFocus>Open compAIny with your own link</h2>
        <p>This page doesn't have your key, or the key has changed. The key makes sure that only you can give orders, and not your agents or another program on this Mac.</p>
        <p>In Terminal, go to the compAIny folder and run:</p>
        <pre><code>bun run open</code></pre>
        <p>If this page was already open, it carries on where you left off.</p>
        <form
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
            Or paste the link that compAIny printed when it started
            <input value={text} onChange={(event) => setText(event.target.value)} autoComplete="off" autoCapitalize="off" spellCheck={false} required />
          </label>
          <Problem text={error} />
          <div className="buttons"><button className="primary" disabled={busy}>{busy ? "Checking…" : "Sign in"}</button></div>
        </form>
      </div>
    </dialog>
  );
}
