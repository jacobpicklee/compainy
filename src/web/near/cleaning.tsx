import { useEffect, useRef, useState, type ReactNode } from "react";
import type { Agent, Cleaning, CleaningRule, Company, Leftover } from "../../shared/types.ts";
import { useApp } from "../app.tsx";
import { api } from "../lib/api.ts";
import { changeRules, isSame, when } from "../lib/cleaning.ts";
import type { CompanyState } from "../lib/state.ts";
import { count, size } from "../lib/text.ts";
import { Ago, Problem, useAction, useNow } from "../ui.tsx";
import { MessageItem } from "./conversation.tsx";
import { Doc } from "./work.tsx";

const LATEST = 5;
const DAY = 86_400_000;
/** For something that the owner adds with one click. */
const USUAL = { keep: 0, days: 14, overGb: null };

/** What the Janitor would throw away, and the list that says what they may. */
export function CleaningUp({ agent, state }: { agent: Agent; state: CompanyState }) {
  const { live } = useApp();
  const company = state.company!;
  const rules = company.settings.cleaning ?? [];
  const reports = Object.values(state.messages).filter(({ from }) => from === agent.id).sort((a, b) => b.createdAt - a.createdAt).slice(0, LATEST);
  const isCleaning = agent.activity.state === "running";
  const { cleaning, setCleaning, error, reload } = useCleaning(
    company.id, isCleaning,
    // Any of these can change what they would say.
    JSON.stringify([rules, reports[0]?.id, Object.values(state.cards).map(({ column }) => column)]),
  );
  const clean = useAction();
  const save = useAction();
  /** What was pressed last, to show a problem next to it. */
  const [pressed, setPressed] = useState<string>();
  // What was pressed may be gone afterwards, so the focus goes to what was around it.
  const top = useRef<HTMLElement>(null), list = useRef<HTMLDivElement>(null);
  const change = (key: string, work: (rules: CleaningRule[]) => CleaningRule[], around: HTMLElement | null, done?: () => void) => {
    setPressed(key);
    void save.run(async () => {
      live.put({ type: "company.updated", company: await changeRules(company.id, work) });
      around?.focus({ preventScroll: true });
      done?.();
    });
  };
  const problemOf = (key: string) => <Problem text={pressed === key ? save.error : null} />;

  const busy = clean.busy || isCleaning;
  const going = cleaning?.going ?? [];
  const found = cleaning?.found.filter(({ path }) => !rules.some((rule) => rule.path === path)) ?? [];
  return (
    <>
      <section className="cleaning" ref={top} tabIndex={-1} aria-label="What would go now">
        {error ? (
          <><Problem text={error} /><div className="buttons"><button type="button" className="plain" onClick={reload}>Try again</button></div></>
        ) : !cleaning ? (
          <p className="help" role="status">Looking around…</p>
        ) : going.length === 0 ? (
          <p>{rules.length ? "There's nothing to throw away right now." : "There's nothing on your list yet, so nothing gets thrown away."}</p>
        ) : (
          <>
            <h3>{size(going.reduce((sum, { bytes }) => sum + bytes, 0))} can go</h3>
            <Leftovers items={going} />
            {cleaning.blocked && <p>{cleaning.blocked}</p>}
          </>
        )}
        <Problem text={clean.error} />
        {!error && going.length > 0 && (
          <div className="buttons">
            <button
              type="button" className="ink" disabled={busy || cleaning!.blocked !== null}
              onClick={() => clean.run(async () => {
                try {
                  setCleaning(await api.clean(company.id));
                } catch (problem) {
                  // It may say why it's blocked now.
                  reload();
                  throw problem;
                }
                top.current?.focus({ preventScroll: true });
              })}
            >
              {busy ? "Cleaning up…" : "Clean up now"}
            </button>
          </div>
        )}
        <p className="help">
          {agent.name} cleans every night from 4:00, when no card is in progress.{" "}
          {cleaning && (cleaning.last ? <>Last time was <Ago at={cleaning.last.at} />, and {size(cleaning.last.bytes)} went.</> : "They haven't cleaned here yet.")}
        </p>
      </section>

      {found.length > 0 && (
        <section className="cleaning" aria-labelledby="found">
          <h3 id="found">Big, old and not on your list</h3>
          <Leftovers items={found}>
            {({ path }) => (
              <>
                <button type="button" className="quiet" disabled={save.busy} aria-label={`Add ${path} to the list`} onClick={() => change(path, (rules) => [...rules, { path, ...USUAL }], list.current)}>Add to the list</button>
                {problemOf(path)}
              </>
            )}
          </Leftovers>
          <p className="help">Adding something doesn't throw it away yet. It goes at the next cleaning, if it hasn't changed for {USUAL.days} days.</p>
        </section>
      )}

      <div className="folders" ref={list} tabIndex={-1}>
        {cleaning && cleaning.staying.length > 0 && (
          <Doc title="On the list, but staying" note={String(cleaning.staying.length)} closed>
            <Leftovers items={cleaning.staying}>{({ why }) => <p>{why}</p>}</Leftovers>
          </Doc>
        )}
        <Doc title="Your list" note={String(rules.length)} closed={rules.length > 0}>
          <p className="help">{agent.name} throws away only this, and only what git ignores in the project folder.</p>
          {rules.length > 0 && (
            <ul className="leftovers">
              {rules.map((rule, i) => (
                <li key={i}>
                  <p><code>{rule.path}</code>: {when(rule)}</p>
                  <button type="button" className="quiet" disabled={save.busy} aria-label={`Remove ${rule.path} from the list`} onClick={() => change(`remove ${i}`, (rules) => rules.filter((other) => !isSame(other, rule)), list.current)}>Remove</button>
                  {problemOf(`remove ${i}`)}
                </li>
              ))}
            </ul>
          )}
          <NewRule busy={save.busy} problem={problemOf("new")} add={(rule, done) => change("new", (rules) => [...rules, rule], null, done)} />
        </Doc>
        {reports.length > 0 && (
          <Doc title="What they told you" closed>
            <div className="conversation"><ol>{reports.map((message) => <MessageItem key={message.id} message={message} state={state} />)}</ol></div>
          </Doc>
        )}
      </div>
    </>
  );
}

/** What the server says about the repository, asked again when `version` changes and after every cleaning. */
function useCleaning(companyId: Company["id"], isCleaning: boolean, version: string) {
  const [cleaning, setCleaning] = useState<Cleaning | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [tries, setTries] = useState(0);
  useEffect(() => {
    // Halfway through, the answer would be out of date at once.
    if (isCleaning) return;
    let current = true;
    api.cleaning(companyId).then(
      (answer) => {
        if (!current) return;
        setCleaning(answer);
        setError(null);
      },
      (problem: Error) => current && setError(problem.message),
    );
    return () => void (current = false);
  }, [companyId, isCleaning, version, tries]);
  const reload = () => {
    setError(null);
    setTries((tries) => tries + 1);
  };
  return { cleaning, setCleaning, error, reload };
}

function Leftovers<T extends Leftover>({ items, children }: { items: T[]; children?(item: T): ReactNode }) {
  const now = useNow();
  return (
    <ul className="leftovers">
      {items.map((item) => {
        const days = Math.floor((now - item.changedAt) / DAY);
        return (
          <li key={item.path}>
            <p><code>{item.path}</code></p>
            <p className="help">{size(item.bytes)}, {days < 1 ? "changed today" : `unchanged for ${count(days, "day")}`}</p>
            {children?.(item)}
          </li>
        );
      })}
    </ul>
  );
}

const EMPTY = { path: "", days: "14", keep: "0", overGb: "" };

function NewRule({ busy, problem, add }: { busy: boolean; problem: ReactNode; /** `done` comes once it's saved. */ add(rule: CleaningRule, done: () => void): void }) {
  const [values, setValues] = useState(EMPTY);
  const set = (change: Partial<typeof EMPTY>) => setValues({ ...values, ...change });
  const top = values.path.split("/")[0]!.trim();
  return (
    <form
      className="fields"
      aria-labelledby="new-rule"
      onSubmit={(event) => {
        event.preventDefault();
        add({ path: values.path.trim(), days: Number(values.days), keep: Number(values.keep), overGb: values.overGb ? Number(values.overGb) : null }, () => setValues(EMPTY));
      }}
    >
      <h4 id="new-rule">Add something</h4>
      <label>
        Folder or file
        <input value={values.path} required autoComplete="off" autoCapitalize="off" spellCheck={false} aria-describedby="rule-help" onChange={(event) => set({ path: event.target.value })} />
      </label>
      <p className="help" id="rule-help">Inside the project folder, such as target/debug. With target/content/* it's everything in target/content, one by one.</p>
      <div className="agent-fields">
        <label>Unchanged for, in days<input type="number" min="0" step="1" required value={values.days} onChange={(event) => set({ days: event.target.value })} /></label>
        <label>Always keep the newest<input type="number" min="0" step="1" required value={values.keep} onChange={(event) => set({ keep: event.target.value })} /></label>
      </div>
      <label>Only when {top || "the top folder"} is over, in GB. You can leave this empty.<input type="number" min="0" step="any" value={values.overGb} onChange={(event) => set({ overGb: event.target.value })} /></label>
      {problem}
      <div className="buttons"><button className="plain" disabled={busy}>{busy ? "Saving…" : "Add to the list"}</button></div>
    </form>
  );
}
