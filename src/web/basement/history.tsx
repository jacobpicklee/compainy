// The oscilloscope: how every number was before.
import { useEffect, useState } from "react";
import type { MetricsHistory, Range, SeriesId } from "../../shared/basement.ts";
import { basement as api } from "../lib/api.ts";
import { inUnit, RANGES, SERIES, SERIES_IDS, stepText, valueOf } from "../lib/basement-text.ts";
import { Link, navigate, urls } from "../lib/router.tsx";
import { Near } from "../near/near.tsx";
import { Problem } from "../ui.tsx";
import { BACK, Chart, useBasement, type Close } from "./shared.tsx";
import { THING_OF } from "./things.ts";

/** Looks again as often as there's a new point, but not more often than this. */
const LEAST = 5000;

function useHistory(series: SeriesId, range: Range) {
  const { state } = useBasement();
  const [loaded, setLoaded] = useState<MetricsHistory | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    let here = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () =>
      api.history(series, range).then(
        (history) => {
          if (!here) return;
          setLoaded(history);
          setError(null);
          timer = setTimeout(look, Math.min(Math.max(LEAST, history.step), 60_000));
        },
        (problem: Error) => here && setError(problem.message),
      );
    void look();
    return () => {
      here = false;
      clearTimeout(timer);
    };
  }, [series, range, tries]);
  const right = loaded?.series === series && loaded.range === range ? loaded : null;
  // The last hour is in the room already.
  const kept = range === "1h" ? state.series.find((one) => one.series === series) : undefined;
  return { history: right ?? kept ?? null, error, retry: () => { setError(null); setTries(tries + 1); } };
}

export function History({ series, close }: Close & { series: SeriesId }) {
  const { state } = useBasement();
  const [range, setRange] = useState<Range>("1h");
  const { name, where } = SERIES[series];
  const { history, error, retry } = useHistory(series, range);
  const points = history?.points ?? [];
  const low = Math.min(...points.map((point) => point.low ?? point.value)), high = Math.max(...points.map((point) => point.high ?? point.value));
  const mean = points.reduce((sum, { value }) => sum + value, 0) / points.length;
  const { last } = RANGES.find(({ id }) => id === range)!;
  const say = (value: number) => (history && points.length ? inUnit(history, value) : "–");
  return (
    <Near
      kind="scope" label={`History of ${name}`} close={close} back={BACK}
      head={<><h2>{name}</h2><p className="scope-where">{where}</p></>}
      foot={
        <div className="scope-knobs">
          <div className="programs" role="group" aria-label="What to show">
            {SERIES_IDS.map((id) => <button key={id} type="button" aria-pressed={id === series} onClick={() => navigate(urls.basement(THING_OF[id]), { replace: true })}>{SERIES[id].name}</button>)}
          </div>
          <div className="programs" role="group" aria-label="How far back">
            {RANGES.map(({ id, name }) => <button key={id} type="button" aria-pressed={id === range} onClick={() => setRange(id)}>{name}</button>)}
          </div>
        </div>
      }
    >
      <div className="scope-screen">
        {history && points.length > 0
          ? <Chart history={history} metrics={state.metrics} label={`${name} over ${last}, from ${say(low)} to ${say(high)}`} />
          : <div className="chart no-signal"><p>{error ? "No signal" : history ? "Nothing measured yet" : "Warming up…"}</p></div>}
        <dl className="scope-readout">
          <div><dt>Now</dt><dd>{valueOf(series, state)}</dd></div>
          <div><dt>Lowest</dt><dd>{say(low)}</dd></div>
          <div><dt>Highest</dt><dd>{say(high)}</dd></div>
          <div><dt>On average</dt><dd>{say(mean)}</dd></div>
        </dl>
        {error ? <><Problem text={error} /><button type="button" className="quiet" onClick={retry}>Try again</button></>
          : <p className="help">Over {last}.{history && ` ${stepText(history.step)}, kept for 90 days.`}</p>}
        <Link className="quiet" to={urls.basement("computer")} replace>Everything on one screen</Link>
      </div>
    </Near>
  );
}
