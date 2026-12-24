import { useEffect, useRef } from "react";

/** After a link straight to something, there's no button that the browser can give the focus back to. */
export function useReturningFocus(focus: string | null) {
  const last = useRef(focus);
  useEffect(() => {
    if (focus === null && last.current !== null && document.activeElement === document.body) {
      const name = CSS.escape(last.current);
      document.querySelector<HTMLElement>(`[data-use="${name}"], [data-person="${name}"]`)?.focus({ preventScroll: true });
    }
    last.current = focus;
  }, [focus]);
}
