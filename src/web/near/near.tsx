// Something from the world, held close: a board, a sheet of paper, a screen.
import { useLayoutEffect, useRef, type ReactNode } from "react";

/** Clicking next to it or pressing Escape puts it back. */
export function Near({ kind, label, close, back = "Back to the office", children, talking }: {
  kind: string; label: string; close(): void; back?: string; children: ReactNode;
  /** Somebody stands in front of the room, instead of something in the hand. */
  talking?: boolean;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const held = useRef(true);
  /** Where the pointer went down, so that selecting text past the edge doesn't put it away. */
  const pressed = useRef<EventTarget | null>(null);
  useLayoutEffect(() => {
    const dialog = ref.current!;
    held.current = true;
    if (!dialog.open) dialog.showModal();
    // Taking the focus scrolls to the middle of something tall.
    dialog.scrollTop = 0;
    return () => {
      held.current = false;
      dialog.close();
    };
  }, []);
  return (
    <dialog
      ref={ref} className={talking ? "near clear" : "near"} aria-label={label}
      onCancel={(event) => {
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        close();
      }}
      // Some browsers close it themselves when Escape is pressed twice.
      onClose={(event) => event.target === event.currentTarget && held.current && close()}
      onPointerDown={(event) => void (pressed.current = event.target)}
      onClick={(event) => event.target === event.currentTarget && pressed.current === event.currentTarget && close()}
    >
      <div className={`prop ${kind}`} tabIndex={-1}>
        {/* Stays in sight while something long scrolls by. */}
        {!talking && <div className="rail"><PutBack close={close} label={back} /></div>}
        {children}
      </div>
    </dialog>
  );
}

export const PutBack = ({ close, label = "Back to the office" }: { close(): void; label?: string }) => (
  <button type="button" className="put-back" onClick={close} aria-label={label}>×</button>
);
