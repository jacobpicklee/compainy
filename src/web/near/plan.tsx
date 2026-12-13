import type { EngineStatus } from "../../shared/types.ts";
import { formatWhen } from "../ui.tsx";

const LIMIT_NAMES: Record<string, string> = { five_hour: "5-hour limit", seven_day: "Weekly limit", seven_day_opus: "Weekly Opus limit", seven_day_sonnet: "Weekly Sonnet limit" };

/** How much of the owner's Claude plan is used. */
export function PlanLimits({ status }: { status: EngineStatus }) {
  const limits = Object.entries(status.planUsage);
  const { usagePause } = status;
  return (
    <>
      {usagePause && <p>New work is on hold{usagePause.until ? ` until ${formatWhen(usagePause.until)}` : ""}. {usagePause.reason.replace(/\.$/, "")}. Work starts again by itself when the limit resets.</p>}
      {limits.length === 0 ? (
        <p className="help">Limits show up here after an agent's first turn.</p>
      ) : (
        <ul className="limits">
          {limits.map(([type, { utilization, resetsAt }]) => {
            const name = LIMIT_NAMES[type] ?? type.replaceAll("_", " ");
            return (
              <li key={type}>
                <span>{name}</span>
                <span>{utilization === null ? "Not known" : `${Math.round(utilization * 100)}% used`}</span>
                <Meter share={utilization ?? 0} label={name} />
                {resetsAt && <span className="help">Resets {formatWhen(resetsAt)}</span>}
              </li>
            );
          })}
        </ul>
      )}
    </>
  );
}

export const Meter = ({ share, label }: { share: number; label: string }) => (
  <div className="meter" role="img" aria-label={`${label}: ${Math.round(share * 100)}% used`}><i style={{ width: `${Math.min(1, share) * 100}%` }} /></div>
);
