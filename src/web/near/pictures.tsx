// Pictures that the team shows the owner, such as a mock-up or the finished work.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties } from "react";
import type { Picture } from "../../shared/types.ts";
import { api } from "../lib/api.ts";

export const Pictures = ({ pictures = [] }: { pictures?: Picture[] }) =>
  pictures.length > 0 && <ul className="pictures">{pictures.map((picture) => <Shown key={picture.id} picture={picture} />)}</ul>;

function Shown({ picture: { id, caption, width, height } }: { picture: Picture }) {
  /** Undefined while it loads, and null if it can't be shown. */
  const [src, setSrc] = useState<string | null>();
  const [large, setLarge] = useState(false);
  // The server wants the key, which an address in the page can't carry. So the page loads it itself.
  useEffect(() => {
    let current = true;
    let url: string | undefined;
    api.picture(id).then(
      (file) => current && setSrc((url = URL.createObjectURL(file))),
      () => current && setSrc(null),
    );
    return () => {
      current = false;
      if (url) URL.revokeObjectURL(url);
    };
  }, [id]);
  return (
    <li style={{ "--w": width, "--h": height } as CSSProperties}>
      {src ? (
        <button type="button" className="frame" aria-haspopup="dialog" onClick={() => setLarge(true)}>
          <img src={src} alt={caption} onError={() => setSrc(null)} />
        </button>
      ) : (
        <div className="frame">{src === null && <p className="help">This picture couldn't be loaded.</p>}</div>
      )}
      <p className="help">{caption}</p>
      {src && large && <Large src={src} caption={caption} close={() => setLarge(false)} />}
    </li>
  );
}

/** Fills the window. What doesn't fit in full detail can be scrolled to. A click anywhere puts it away. */
function Large({ src, caption, close }: { src: string; caption: string; close(): void }) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    // A step for the browser's back button, which is taken back when it was closed in another way.
    let wentBack = false;
    const onBack = () => {
      wentBack = true;
      close();
    };
    history.pushState(history.state, "");
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("popstate", onBack);
      if (!wentBack) history.back();
      dialog.close();
    };
  }, []);
  return (
    <dialog ref={ref} className="large" aria-label={caption} onClose={close} onClick={close}>
      <button type="button"><img src={src} alt={`${caption}. Put it away`} /></button>
    </dialog>
  );
}
