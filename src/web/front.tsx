// The street, with the front of the building. Every company has a floor.
import { useMemo } from "react";
import { Place, useApp } from "./app.tsx";
import { leave, navigate, urls, type Route } from "./lib/router.tsx";
import { overLimit } from "./lib/room.ts";
import { count, teamOf } from "./lib/text.ts";
import { pendingOrders } from "./lib/basement.ts";
import { FrontDesk } from "./near/front-desk.tsx";
import { Lease } from "./near/lease.tsx";
import { Building } from "./office/building.tsx";
import { lookOf } from "./office/looks.ts";
import { steady } from "./office/props.ts";
import type { Storey } from "./office/street.ts";
import { CATS, lookOfOwner, SUITE_THEME } from "./suite/look.ts";
import { penthouse } from "./suite/penthouse.ts";
import { useHour } from "./ui.tsx";

/** Only as long as there's no company yet. */
const EMPTY: Storey = { id: "new", name: "", lights: false, theme: null, people: [] };

/** `route` is null while the owner is on their way to another place. */
export function Front({ route, entering }: { route: Route | null; entering: string | null }) {
  const { companies, waiting, status, notices, live, basement } = useApp();
  const { hour, christmas } = useHour(status?.settings.christmas);
  const { owner } = status?.settings ?? {};
  const suite = useMemo((): Storey => ({ id: "suite", name: "CEO", lights: true, theme: SUITE_THEME, people: [], inside: penthouse(lookOfOwner(owner, christmas)) }), [owner, christmas]);
  const floors = useMemo(
    () => (companies ?? []).map(({ company, agents }): Storey => ({
      id: company.id, name: company.name, lights: !company.paused, theme: steady(company.theme),
      people: teamOf(agents).map((agent) => ({ role: agent.role, look: lookOf(agent), state: agent.activity.state, asking: waiting[company.id]?.agentIds.includes(agent.id) ?? false })),
    })),
    [companies, waiting],
  );
  // Nobody can miss where to begin.
  const storeys = useMemo((): Storey[] => [...(floors.length ? floors : [EMPTY]), suite], [floors, suite]);
  if (!companies) return <p className="sr-only" role="status">Walking to the building…</p>;

  const labelOf = (id: string) => {
    if (id === "suite") return `Your own suite on the top floor, with ${CATS.length} cats. Send cards down to every company from here`;
    const summary = companies.find(({ company }) => company.id === id);
    if (!summary) return "An empty floor. Start a company here";
    const { company, agents, todayUsd } = summary;
    const names = agents.filter((agent) => waiting[id]?.agentIds.includes(agent.id)).map(({ name }) => name);
    return [
      company.name, names.length ? `${names.join(" and ")} ${names.length > 1 ? "are" : "is"} waiting for you` : "Nobody needs you",
      company.paused && "The lights are off", overLimit(company, todayUsd) && "Today's limit is used up",
    ].filter(Boolean).join(". ");
  };
  const orders = basement ? pendingOrders(basement).length : 0;
  const below = ["The basement: tech support for this Mac", basement?.paused ? "Paused" : basement?.headline, orders > 0 && `${count(orders, "work order waits", "work orders wait")} for you`].filter(Boolean).join(". ");
  const [notice] = notices;
  return (
    <main>
      <Place>The street, in front of the building</Place>
      <Building
        hour={hour} christmas={christmas} entering={entering} storeys={storeys} labelOf={labelOf}
        onFloor={(id) => navigate(id === "new" ? "/new" : id === "suite" ? urls.suite() : urls.company(id))}
        entrance={{ label: "The entrance, with the settings of the building", onClick: () => navigate("/settings") }}
        sign={notice && { text: notice.short, label: notice.long, onClick: notice.kind === "lost" ? live.retryNow : () => navigate("/settings") }}
        basement={{ state: basement, label: below, onClick: () => navigate(urls.basement()) }}
        floorSigns={Object.fromEntries(companies.filter(({ company, todayUsd }) => overLimit(company, todayUsd)).map(({ company }) => [company.id, "Daily limit used up"]))}
      />
      {route?.page === "new-company" && <Lease first={companies.length === 0} close={() => leave("/")} />}
      {route?.page === "settings" && <FrontDesk close={() => leave("/")} />}
    </main>
  );
}
