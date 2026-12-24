// The basement under the building: tech support for the Mac it all runs on, and what the owner
// looks at closely in it. Like office.tsx for a company.
import { useMemo } from "react";
import { Place, useApp } from "../app.tsx";
import { useReturningFocus } from "../focus.ts";
import { basement as api } from "../lib/api.ts";
import type { BasementConnection } from "../lib/basement-live.ts";
import { pendingOrders, techOf, type BasementState } from "../lib/basement.ts";
import { leave, navigate, urls, type CellarThing, type Route } from "../lib/router.tsx";
import type { Sign } from "../office/sign.tsx";
import { useAction, useHour } from "../ui.tsx";
import { Held } from "./held.tsx";
import { BasementRoom } from "./room.tsx";
import { BasementProvider } from "./shared.tsx";
import type { Thing } from "./things.ts";

const HOME = urls.basement();
const goBack = () => leave(HOME);

/** `route` is null while the owner is on their way to another place. */
export function Basement({ route, state, live }: { route: Route | null; state: BasementState; live: BasementConnection }) {
  const { status, notices } = useApp();
  const { christmas } = useHour(status?.settings.christmas);
  const thing: CellarThing | null = route?.page === "basement" ? route.thing : null;
  const focus: Thing | null = thing === "gpu" ? "racks" : thing;
  useReturningFocus(focus);
  const tech = techOf(state);
  const stop = useAction();
  const use = (what: Thing) => {
    if (what !== "stop") return navigate(urls.basement(what));
    const paused = !live.getView().state!.paused;
    void stop.run(async () => {
      await api.setMode({ paused });
      const { mode } = live.getView().state!;
      live.put({ type: "basement.mode", mode, paused });
    });
  };

  const [notice] = notices;
  const sign: Sign | null =
    stop.error ? { text: "The button is stuck", label: stop.error, onClick: () => use("stop") }
    : notice?.kind === "lost" ? { text: notice.short, label: notice.long, onClick: live.retryNow }
    : state.paused ? { text: "Paused", label: "Everything the tech does is paused. Press this to start again.", onClick: () => use("stop") }
    : notice ? { text: notice.short, label: notice.long, onClick: () => use("computer") }
    : null;
  const context = useMemo(() => ({ state, live }), [state, live]);
  const waiting = pendingOrders(state).length;
  return (
    <BasementProvider value={context}>
      <main>
        <Place>The basement: tech support for this Mac</Place>
        <BasementRoom state={state} tech={tech} christmas={christmas} focus={focus} sign={sign} onUse={use} />
        <p className="sr-only" role="status">{stop.error ?? (state.paused ? `${tech.name} is paused. He still watches the Mac, but does nothing.` : waiting > 0 ? `${tech.name} waits for you at the help desk.` : "")}</p>
        {thing && <Held thing={thing} close={goBack} />}
      </main>
    </BasementProvider>
  );
}
