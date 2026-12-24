// What everybody who checked a card found, round by round.
import type { Card, Finding, Task, Verdict } from "../../shared/types.ts";
import { lastWords, lookedAgain } from "../../shared/verdicts.ts";
import { found, outcomeOf, roundsOf, standing } from "../lib/checks.ts";
import type { CompanyState } from "../lib/state.ts";
import { ROLE_NAMES } from "../lib/text.ts";
import { Ago, Long, Prose, Who } from "../ui.tsx";
import { Doc } from "./work.tsx";

export function Checks({ card, work, state }: { card: Card; work: Task; state: CompanyState }) {
  const { verdicts = [] } = work;
  const unchecked = lastWords(verdicts).filter((verdict) => verdict.unchecked);
  const rounds = roundsOf(verdicts);
  return (
    <>
      <p className="standing">{standing(card, work, state)}</p>
      {unchecked.map(({ role, agentId, unchecked }) => (
        <section key={role} className="unchecked">
          <h3><Who id={agentId} agents={state.agents} start /> couldn't check</h3>
          <Long text={unchecked!} />
        </section>
      ))}
      {rounds.length > 0 && (
        <div className="folders">
          {rounds.map(({ round, verdicts: those, open, note }, i) => (
            <Doc key={round} title={`Round ${round}`} note={note} closed={i > 0 && !open}>
              <div className="round">
                {those[0]!.onlyMerge && <p>This round only looked at how the card was merged with newer work.</p>}
                {those.map((verdict) => <Look key={verdict.role} verdict={verdict} again={lookedAgain(verdict, verdicts)} state={state} />)}
              </div>
            </Doc>
          ))}
        </div>
      )}
    </>
  );
}

/** What one of them handed in. What they couldn't check is at the top of the page, unless they looked `again`. */
function Look({ verdict, again, state }: { verdict: Verdict; again: Verdict | undefined; state: CompanyState }) {
  const { agentId, role, findings, looked, unchecked, at } = verdict;
  return (
    <section className="look">
      <h4><Who id={agentId} agents={state.agents} start /> {found(verdict)}</h4>
      <p className="task-facts">
        {findings.length > 0 && <span className={`status ${again ? (again.findings.length ? "" : "merged") : "changes_requested"}`}>{outcomeOf(again)}</span>}
        <span className="help">{ROLE_NAMES[role]}, <Ago at={at} /></span>
      </p>
      {findings.length > 0 && <ol className="findings" data-open={!again || undefined}>{findings.map((finding, i) => <Found key={i} finding={finding} />)}</ol>}
      {again && unchecked && <><h5>Couldn't check</h5><Long text={unchecked} /></>}
      <details className="more"><summary>What they looked at</summary><Prose text={looked} /></details>
    </section>
  );
}

const Found = ({ finding: { where, what, how, instead } }: { finding: Finding }) => (
  <li>
    <div className="where"><Long text={where} /></div>
    <Long text={what} />
    <details className="more">
      <summary>How they know, and what to do instead</summary>
      <h5>How they know</h5><Prose text={how} />
      <h5>Instead</h5><Prose text={instead} />
    </details>
  </li>
);
