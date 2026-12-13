import { useApp } from "../app.tsx";
import { leave, Link, urls } from "../lib/router.tsx";
import type { Close } from "../office.tsx";
import { Near } from "./near.tsx";

/** A button for every floor, lit where somebody waits. */
export function Lift({ state, close }: Close) {
  const { companies, waiting } = useApp();
  const here = state.company!;
  const floors = companies?.map(({ company }) => company) ?? [here];
  return (
    <Near kind="panel" label="Elevator" close={close}>
      <ol>
        {floors.map(({ id, name }, i) => {
          const lit = (waiting[id]?.cards ?? 0) > 0;
          return (
            <li key={id}>
              <Link
                to={urls.company(id)} replace data-lit={lit || undefined} aria-current={id === here.id || undefined}
                onClick={(event) => {
                  if (id !== here.id) return;
                  event.preventDefault();
                  leave(urls.company(id));
                }}
              >
                <b>{i + 1}</b><span>{name}{lit && <span className="sr-only">, somebody is waiting for you</span>}</span>
              </Link>
            </li>
          );
        }).reverse()}
        <li><Link to="/" replace><b>S</b><span>Street</span></Link></li>
      </ol>
    </Near>
  );
}
