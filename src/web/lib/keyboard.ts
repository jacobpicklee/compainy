// A phone's keyboard covers the bottom of the page without telling the layout.
// Safari scrolls a field into view, but not the button that sends it.

const GAP = 12;

/** How far to scroll so that the form shows in what the keyboard leaves free. The field itself matters most. */
export function scrollFor(field: { top: number; bottom: number }, end: number, view: { top: number; bottom: number }): number {
  const down = Math.max(0, end + GAP - view.bottom);
  const room = field.top - GAP - view.top;
  return room < 0 ? room : Math.min(down, room);
}

/** What moves the field when it scrolls. */
function scrollerOf(field: Element): Element {
  for (let at = field.parentElement; at; at = at.parentElement) {
    if (at.scrollHeight > at.clientHeight && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  }
  return document.documentElement;
}

/** Keeps the form being typed in above the keyboard. */
export function watchKeyboard() {
  const view = window.visualViewport;
  if (!view || !matchMedia("(pointer: coarse)").matches) return;
  const root = document.documentElement;
  const reveal = () => {
    // Zoomed in, the owner moves around by hand.
    const covered = view.scale > 1.01 ? 0 : Math.round(root.clientHeight - view.height);
    // Room to scroll the end of the page above the keyboard.
    root.style.setProperty("--keyboard", covered > 100 ? `${covered}px` : "0px");
    const field = document.activeElement;
    if (covered <= 100 || !field?.matches("textarea, input")) return;
    const buttons = field.closest("form")?.querySelector(".buttons");
    const box = field.getBoundingClientRect();
    const scroller = scrollerOf(field);
    const around = scroller.getBoundingClientRect();
    // Only a button that belongs to this field, not the one at the end of a long form.
    const near = buttons && field.closest("form")!.querySelectorAll("textarea, input:not([type=radio])").length === 1;
    const by = scrollFor(box, near ? buttons.getBoundingClientRect().bottom : box.bottom, {
      top: Math.max(view.offsetTop, around.top), bottom: Math.min(view.offsetTop + view.height, around.bottom),
    });
    if (Math.abs(by) > 1) scroller.scrollBy({ top: by });
  };
  view.addEventListener("resize", reveal);
  // Moving to another field keeps the keyboard, so nothing is resized.
  document.addEventListener("focusin", () => setTimeout(reveal, 50));
}
