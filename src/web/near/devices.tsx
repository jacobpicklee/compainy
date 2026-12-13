import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { encode } from "uqr";
import { keyLink } from "../../shared/auth.ts";
import { access } from "../lib/access.ts";
import { api } from "../lib/api.ts";
import { Problem, useAction } from "../ui.tsx";

/** Hands the sign-in link to a phone or another computer. Hidden until asked for, because the link is a password. */
export function OtherDevices() {
  const [addresses, setAddresses] = useState<string[] | null>(null);
  const key = useSyncExternalStore(access.subscribe, access.key);
  const { busy, error, run } = useAction();
  const look = () => run(async () => setAddresses((await api.addresses()).addresses));
  const address = addresses?.[0];
  return (
    <section className="devices" aria-labelledby="devices">
      <h3 id="devices">Open on another device</h3>
      <p>Use compAIny from your phone or another computer that's on your Tailscale network.</p>
      {address ? (
        <SignInLink link={keyLink(address, key ?? "")} />
      ) : (
        addresses && (
          <div className="devices-setup" role="status">
            <p>Tailscale isn't sharing compAIny yet. In Terminal on your Mac, go to the compAIny folder and run:</p>
            <pre><code>bun run share</code></pre>
          </div>
        )
      )}
      <Problem text={error} />
      <div className="buttons">
        {address ? (
          <button type="button" className="plain" onClick={() => setAddresses(null)}>Hide the link and code</button>
        ) : (
          <button type="button" className="plain" disabled={busy} onClick={look}>{busy ? "Looking…" : addresses ? "Look again" : "Show the link and code"}</button>
        )}
      </div>
    </section>
  );
}

function SignInLink({ link }: { link: string }) {
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  const text = useRef<HTMLElement>(null);
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => box.current?.focus(), []);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied("yes");
    } catch {
      getSelection()?.selectAllChildren(text.current!);
      setCopied("no");
    }
  };
  return (
    <div className="devices-link" ref={box} tabIndex={-1} role="group" aria-label="Sign-in link and code">
      <p><strong>Treat this link like a password.</strong> Anyone on your network who has it can give your agents orders.</p>
      <p>Scan the code with the phone's camera:</p>
      <QrCode text={link} />
      <p>Or open this link on the other device:</p>
      <p><code ref={text} className="link-text">{link}</code></p>
      <div className="buttons">
        <button type="button" className="ink" onClick={copy}>Copy link</button>
        <span role="status" className="help">{copied === "yes" ? "Copied" : copied === "no" && "Couldn't copy it. The link is selected, so copy it yourself."}</span>
      </div>
    </div>
  );
}

/** Drawn here, so the link goes nowhere. Always dark on light, which every camera can read. */
function QrCode({ text }: { text: string }) {
  const { size, data } = useMemo(() => encode(text, { ecc: "M", border: 4 }), [text]);
  const dots = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : []))).join("");
  return (
    <svg className="qr" viewBox={`0 0 ${size} ${size}`} role="img" aria-label="QR code of the sign-in link" shapeRendering="crispEdges">
      <path fill="#fff" d={`M0 0h${size}v${size}H0z`} />
      <path fill="#000" d={dots} />
    </svg>
  );
}
