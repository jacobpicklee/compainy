// The folders outside the repository that the owner opened to the agents, such as the one with the
// browser that QA needs. Without what was in them, agents would hand in work that nobody could
// look at, so a company's cards wait until the owner has put it back or closed the folder.
import { opendirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import type { Company, CompanySettings } from "../../shared/types.ts";
import type { Job } from "../store.ts";
import { checkDue } from "./check.ts";
import type { Engine } from "./index.ts";
import { contains } from "./settings.ts";

/** Null while no work is due either, so nothing looks at the disk for an idle company. */
export function folderHold(engine: Engine, company: Company): { cardId: string; text: string } | null {
  const { readPaths, writePaths } = company.settings;
  if (!readPaths.length && !writePaths.length) return null;
  const cardId = nextCard(engine, company.id);
  const text = cardId && folderProblem(company.settings);
  return text ? { cardId, text } : null;
}

/** Whether a missing folder holds it back. The owner is waiting for an answer, and a last step needs no agent. */
export const needsFolders = ({ store }: Engine, { kind, data, result }: Job) =>
  !result && !(kind === "answer" && store.message(data.messageId!)?.from === "user");

/** The card that would get a turn or its check next. */
function nextCard(engine: Engine, companyId: string): string | undefined {
  const { store } = engine;
  const cards = store.cards(companyId);
  return (
    cards.find((card) => checkDue(engine, card.id))?.id ??
    store.jobs("queued").find((job) => job.companyId === companyId && needsFolders(engine, job))?.cardId ??
    cards.find((card) => card.column === "inbox")?.id
  );
}

function folderProblem({ readPaths, writePaths }: CompanySettings): string | null {
  const problems = [...new Set([...readPaths, ...writePaths])].flatMap((path) => {
    // Agents may fill a folder they can write to, so that one may start out empty.
    const state = stateOf(path, !writePaths.some((folder) => contains(folder, path)));
    return state ? [`${contains(homedir(), path) ? path.replace(homedir(), "~") : path} is ${state}`] : [];
  });
  if (!problems.length) return null;
  return `The agents are waiting for what you opened to them in the settings: ${problems.join(", and ")}. Put the content back, or take the path out of the settings. Then work goes on by itself within a minute or so.`;
}

/** Reads no more than it has to, because this runs often. What can't be read may well be fine. */
function stateOf(path: string, hasToHold: boolean): "missing" | "empty" | null {
  try {
    if (!statSync(path).isDirectory() || !hasToHold) return null;
    const folder = opendirSync(path);
    try {
      let entry = folder.readSync();
      // Finder leaves this in folders that look empty.
      while (entry?.name === ".DS_Store") entry = folder.readSync();
      return entry ? null : "empty";
    } finally {
      folder.closeSync();
    }
  } catch (error) {
    return ["ENOENT", "ENOTDIR"].includes((error as NodeJS.ErrnoException).code!) ? "missing" : null;
  }
}
