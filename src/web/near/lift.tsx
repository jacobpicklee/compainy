import { useEffect, useState } from "react";
import { useApp } from "../app.tsx";
import { basement as basementApi } from "../lib/api.ts";
import { pendingOrders } from "../lib/basement.ts";
import { leave, Link, urls } from "../lib/router.tsx";
import { Near } from "./near.tsx";

/** A button for every floor, the suite, the street and the basement, lit where somebody waits. `here` is a company's id, "suite" or "basement". */
export function Lift({ here, close, back }: { here: string; close(): void; back?: string }) {
  const { companies, waiting } = useApp();
  const below = useWaitingBelow();
  const button = (id: string, sign: string | number, name: string, to: string, lit: boolean) => (
    <li key={id}>
      <Link
        to={to} replace data-lit={lit || undefined} aria-current={id === here || undefined}
        onClick={(event) => {
          if (id !== here) return;
          event.preventDefault();
          leave(to);
        }}
      >
        <b>{sign}</b><span>{name}{lit && <span className="sr-only">, somebody is waiting for you</span>}</span>
      </Link>
    </li>
  );
  return (
    <Near kind="panel" label="Elevator" close={close} back={back}>
      <ol>
        {button("suite", "★", "CEO suite", urls.suite(), false)}
        {(companies ?? []).map(({ company: { id, name } }, i) => button(id, i + 1, name, urls.company(id), (waiting[id]?.cards.length ?? 0) > 0)).reverse()}
        {button("street", "S", "Street", "/", false)}
        {button("basement", "B", "Basement", urls.basement(), below)}
      </ol>
    </Near>
  );
}

/** Whether the tech waits for the owner. An office doesn't follow the basement, so it's asked once. */
function useWaitingBelow() {
  const { basement } = useApp();
  const [asked, setAsked] = useState(false);
  const known = basement !== null;
  useEffect(() => {
    if (!known) void basementApi.snapshot().then((snapshot) => setAsked(pendingOrders(snapshot).length > 0), () => {});
  }, [known]);
  return basement ? pendingOrders(basement).length > 0 : asked;
}
