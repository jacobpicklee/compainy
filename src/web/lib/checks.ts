// How far the checking of a card is, in words. Pure, so it can be tested without a browser.
import type { Card, Task, Verdict } from "../../shared/types.ts";
import { lookedAgain, openFindings } from "../../shared/verdicts.ts";
import { isMerging, isUnmerged, needsOwner, waitingFor, type CompanyState } from "./state.ts";
import { count } from "./text.ts";

const CHECKERS = new Set<string>(["reviewer", "qa"]);
const isOver = ({ column }: Card) => ["approval", "deploying", "done", "cancelled"].includes(column);
const names = new Intl.ListFormat("en");

/** The newest round first. */
export const roundsOf = (all: Verdict[]) =>
  [...Map.groupBy(all, ({ round }) => round)].sort(([a], [b]) => b - a).map(([round, verdicts]) => {
    const later = verdicts.filter(({ findings }) => findings.length).map((verdict) => ({ verdict, again: lookedAgain(verdict, all) }));
    const open = later.reduce((sum, { verdict, again }) => sum + (again ? 0 : verdict.findings.length), 0);
    const note = open ? `${open} still open` : !later.length ? "Found nothing" : later.some(({ again }) => again!.findings.length) ? "Looked at again" : "Settled";
    return { round, verdicts, open, note };
  });

/** What a card waits for while nobody works on it, or null if there's nothing to say. */
export function pending(card: Card, state: Pick<CompanyState, "cards" | "tasks" | "company">): string | null {
  if (needsOwner(card)) return null;
  if (isMerging(card)) return `It's ready to be merged. ${state.company?.defaultBranch ?? "The default branch"} has changed since it was checked, so the project's check runs once more first.`;
  if (card.checking) return "The project's check is running on it now.";
  if (card.column === "deploying") {
    const fixed = Object.values(state.cards).find(({ fixingDeploy }) => fixingDeploy);
    if (fixed) return `You approved it. It goes live together with card ${fixed.number}, ${fixed.title}, which has to be fixed first.`;
    return "You approved it, and it's going live now.";
  }
  const others = waitingFor(card, state);
  if (others.length) return `It waits for ${others.map(({ number, title }) => `card ${number}, ${title},`).join(" and ")} to be finished first.`;
  return isUnmerged(card) && !["inbox", "approval"].includes(card.column) ? "Nobody is busy with it right now." : null;
}

/** What the owner reads before anything else on the checks. */
export function standing(card: Card, { assigneeId, verdicts = [] }: Task, { agents, turns }: Pick<CompanyState, "agents" | "turns">): string {
  const open = openFindings(verdicts).length;
  const words = [open > 0 && (open === 1 ? "One thing is still open." : `${open} things are still open.`)];
  if (isOver(card) || isMerging(card)) {
    if (!verdicts.length) words.push("Nobody but the developer checked it.");
    else if (!open) words.push(verdicts.some(({ findings }) => findings.length) ? "Everything that was found is settled." : "Nobody found anything wrong.");
    if (isMerging(card) && !needsOwner(card)) words.push("The project's own check runs once more, and then the card is merged.");
  } else if (card.column === "qa") {
    const looking = Object.values(agents).filter(({ role, activity }) => CHECKERS.has(role) && activity.cardId === card.id && activity.state !== "idle").map(({ name }) => name);
    const handedIn = Math.max(0, ...Object.values(turns).filter(({ cardId, job }) => cardId === card.id && job.startsWith("dev.")).map(({ startedAt }) => startedAt));
    const isUnderWay = verdicts.some(({ at }) => at > handedIn);
    if (card.checking) words.push("The project's own check runs first.");
    else if (looking.length) words.push(`${names.format(looking)} ${looking.length === 1 ? "is" : "are"} ${isUnderWay ? "still looking" : "looking at it now"}.`);
    else if (isUnderWay && !needsOwner(card)) words.push("Somebody still has to look.");
    if (!isUnderWay) words.push(verdicts.length ? "Nobody has handed anything in for this round yet." : "Nobody has handed anything in yet.");
  } else words.push(verdicts.length ? `It's back with ${agents[assigneeId]?.name ?? "the developer"}, and is checked again after that.` : "Nobody has checked it yet. That starts when the developer hands it in.");
  return words.filter(Boolean).join(" ");
}

/** What became of what somebody found. `again` is the look that took its place. */
export const outcomeOf = (again: Verdict | undefined) => (!again ? "Still open" : again.findings.length ? `Looked again in round ${again.round}` : "Settled");

/** Which page of a card is on top when it's opened. `work` is missing on old cards. */
export function firstTab(card: Card, { asks, report, work }: { asks: boolean; report: boolean; work?: Task }) {
  if (asks) return "needs";
  if ((["approval", "deploying", "done"].includes(card.column) || isMerging(card)) && report) return "report";
  if (work && (card.column === "qa" || (card.column === "in_progress" && openFindings(work.verdicts ?? []).length > 0))) return "checks";
  return "request";
}

export const found = ({ findings }: Verdict) => (findings.length ? `found ${count(findings.length, "thing")}` : "found nothing");
