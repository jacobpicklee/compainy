// Something from the world, held close: a board, a sheet of paper, a screen.
import { useLayoutEffect, useRef, type ComponentProps, type ReactNode } from "react";

/**
 * Always fits in the window: only what's between the head and the foot scrolls.
 * Clicking next to it or pressing Escape puts it back.
 */
export function Near({ kind, label, close, back = "Back to the office", head, foot, split, children, talking }: {
  /** Its classes in near.css. One with a `height` there is always that tall, otherwise it's as tall as what's in it. */
  kind: string;
  label: string;
  close(): void;
  back?: string;
  /** Stays at the top, next to the ×. */
  head?: ReactNode;
  /** Stays at the bottom. */
  foot?: ReactNode;
  /** The children are `Scroll`s that each scroll by themselves, such as columns, instead of all of it at once. */
  split?: boolean;
  children: ReactNode;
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
    // So that the arrow keys scroll right away.
    dialog.querySelector<HTMLElement>(".scroll")?.focus({ preventScroll: true, focusVisible: false });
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
        {talking ? children : (
          <>
            <header className="head"><div>{head}</div><PutBack close={close} label={back} /></header>
            {split ? <div className="body split">{children}</div> : <Scroll className="body" label={label}>{children}</Scroll>}
            {foot && <footer className="foot">{foot}</footer>}
          </>
        )}
      </div>
    </dialog>
  );
}

/** A part that scrolls by itself, also with the arrow keys. */
export const Scroll = ({ className = "", label, ...rest }: ComponentProps<"div"> & { label: string }) => (
  <div {...rest} className={`scroll ${className}`} tabIndex={0} role="group" aria-label={label} />
);

export const PutBack = ({ close, label = "Back to the office" }: { close(): void; label?: string }) => (
  <button type="button" className="put-back" onClick={close} aria-label={label}>×</button>
);
