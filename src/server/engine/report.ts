// What the checkers found, in words: for the owner, the developer and each other. Ordinary code
// puts the report together, so it can't leave out what somebody said.
import type { Finding, Verdict } from "../../shared/types.ts";
import { passedCheck } from "./check.ts";
import type { Engine } from "./index.ts";
import { ROLE_NAMES } from "./prompts.ts";
import { roundOf } from "./workflow.ts";

export const findingText = ({ what, where, how, instead }: Finding) => `**${where}**\n\n${what}\n\n**How they know:** ${how}\n\n**Instead:** ${instead}`;

export const verdictText = ({ findings, looked, unchecked }: Pick<Verdict, "findings" | "looked" | "unchecked">) =>
  [
    findings.length ? "**Sent back.**" : "**Nothing found.**",
    ...findings.map((finding, i) => `### ${i + 1}. ${findingText(finding)}`),
    `### Looked at\n\n${looked}`,
    unchecked && `### Couldn't check\n\n${unchecked}`,
  ]
    .filter(Boolean)
    .join("\n\n");

/** What was handed in since the owner last asked for something, oldest first. */
export const currentVerdicts = (engine: Engine, cardId: string): Verdict[] =>
  (engine.store.task(cardId)?.verdicts ?? []).filter(({ round }) => round >= roundOf(engine, cardId).since);

/** The last word of everybody who checked. A look at a merge doesn't replace one at the whole card. */
const lastWords = (verdicts: Verdict[]) =>
  verdicts.filter(({ role, onlyMerge }, i) => !verdicts.slice(i + 1).some((later) => later.role === role && later.onlyMerge === onlyMerge));

/** What nobody has said is settled. */
export const openFindings = (engine: Engine, cardId: string): Finding[] =>
  lastWords(currentVerdicts(engine, cardId)).flatMap(({ findings }) => findings);

export function reportOf(engine: Engine, cardId: string): string {
  const { store } = engine;
  const verdicts = currentVerdicts(engine, cardId);
  const nameOf = ({ agentId, role }: Verdict) => `${store.agent(agentId)!.name} (${ROLE_NAMES[role]})`;
  const whole = verdicts.filter(({ onlyMerge }) => !onlyMerge);
  const names = [...new Set(whole.map(nameOf))];
  const rounds = new Set(whole.map(({ round }) => round)).size;
  const command = passedCheck(engine, cardId);
  const open = openFindings(engine, cardId);
  const unchecked = lastWords(verdicts).flatMap((verdict) => (verdict.unchecked ? [`**${nameOf(verdict)}** couldn't check: ${verdict.unchecked}`] : []));
  return [
    store.task(cardId)!.summary,
    "## How it was checked",
    [
      names.length ? `${new Intl.ListFormat("en").format(names)} checked it, in ${rounds === 1 ? "one round" : `${rounds} rounds`}.` : "Nobody but the developer checked it.",
      verdicts.length > whole.length && `It conflicted with newer work after that, and ${nameOf(verdicts.findLast(({ onlyMerge }) => onlyMerge)!)} checked how that was sorted out.`,
      command && `\`${command}\` passed.`,
    ].filter(Boolean).join(" "),
    ...unchecked,
    ...(open.length ? ["## Still open", ...open.map((finding, i) => `### ${i + 1}. ${findingText(finding)}`)] : []),
  ]
    .filter(Boolean)
    .join("\n\n");
}
