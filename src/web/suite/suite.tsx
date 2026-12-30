// The owner's own floor, on top of all the companies: from here cards go down to any of them.
import { useMemo, useState } from "react";
import { Place, useApp } from "../app.tsx";
import { useReturningFocus } from "../focus.ts";
import { leave, navigate, urls, type Route } from "../lib/router.tsx";
import { count, listed } from "../lib/text.ts";
import { Lease } from "../near/lease.tsx";
import { Lift } from "../near/lift.tsx";
import { styleOf } from "../office/looks.ts";
import { useHour } from "../ui.tsx";
import type { Slot } from "./art.ts";
import { lookOfOwner } from "./look.ts";
import { Mirror } from "./mirror.tsx";
import { SuiteRoom, type Sent } from "./room.tsx";
import { Send } from "./send.tsx";
import { SuiteTray } from "./tray.tsx";

const goBack = () => leave(urls.suite());

/** `route` is null while the owner is on their way to another place. */
export function Suite({ route }: { route: Route | null }) {
  const { companies, waiting, status, notices, live } = useApp();
  const { hour, christmas } = useHour(status?.settings.christmas);
  const [sent, setSent] = useState<Sent | null>(null);
  // From the top down, like the floors outside.
  const slots = useMemo(
    () => (companies ?? []).map(({ company: { id, name, theme, paused } }): Slot => ({ id, name, paused, colour: styleOf(theme ?? null).sign, waiting: waiting[id]?.cards.length ?? 0 })).reverse(),
    [companies, waiting],
  );
  const { thing, to } = route?.page === "suite" ? route : { thing: null };
  useReturningFocus(thing === "send" && to ? `slot-${to}` : thing);
  if (!companies) return null;

  const total = slots.reduce((sum, { waiting }) => sum + waiting, 0);
  const [notice] = notices;
  return (
    <main>
      <Place>Your suite, on the top floor</Place>
      <SuiteRoom
        slots={slots} waiting={total} look={lookOfOwner(status?.settings.owner, christmas)} hour={hour} christmas={christmas} focus={thing} sent={sent}
        sign={notice ? { text: notice.short, label: notice.long, onClick: notice.kind === "lost" ? live.retryNow : () => navigate("/settings") } : null}
        onUse={(what) => navigate(what === "send" ? urls.send() : urls.suite(what))} onSlot={(id) => navigate(urls.send(id))}
      />
      <p className="sr-only" role="status">{sent?.text ?? (total ? `${count(total, "card waits", "cards wait")} for you in the tray` : "")}</p>
      {thing === "send" && (
        <Send key={to ?? ""} companyId={to} close={goBack} onSent={(names) => setSent({ id: (sent?.id ?? 0) + 1, text: `Off it goes to ${listed(names)}!` })} />
      )}
      {thing === "tray" && <SuiteTray close={goBack} />}
      {thing === "mirror" && <Mirror close={goBack} />}
      {thing === "lease" && <Lease first={!companies.length} close={goBack} back="Back to your suite" />}
      {thing === "lift" && <Lift here="suite" close={goBack} back="Back to your suite" />}
    </main>
  );
}
