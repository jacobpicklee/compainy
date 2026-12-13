// Each turn gets its own temp folder: the agent's commands write there instead of
// in a shared one, and it is how we recognise the processes the turn started.
import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { join } from "node:path";

export interface TurnFolder {
  /** Short on purpose: Claude Code ignores a longer one, because sockets go in it. */
  root: string;
  /** $TMPDIR of the agent's commands. Claude Code makes it and picks the name. */
  temp: string;
  /** Package manager caches. */
  cache: string;
  /** Filled by localhost.ts. Only this turn's commands can read it; none can change it. */
  guard: string;
  remove(): void;
}

/** Checks have their own kind of folder: guardians only deal with turns of the same kind. */
export type Kind = "compainy" | "cpycheck";

export function createTurnFolder(kind: Kind = "compainy"): TurnFolder {
  const root = realpathSync(mkdtempSync(`/tmp/${kind}-`));
  const cache = join(root, "cache");
  const guard = join(root, "guard");
  mkdirSync(cache);
  mkdirSync(guard);
  return {
    root,
    temp: join(root, `claude-${process.getuid?.() ?? 0}`),
    cache,
    guard,
    remove() {
      try {
        rmSync(root, { recursive: true, force: true });
      } catch {
        // A leftover temp folder is harmless; macOS clears it.
      }
    },
  };
}
