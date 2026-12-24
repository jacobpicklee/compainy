// Between the hands, which look at the Mac, and the policy, which only decides: what was found
// about an action, in the policy's words, and the protected set as the policy asks for it.
import type { Mark, Target as Guardable } from "../observe/guard.ts";
import type { Prepared as Looked } from "../ops/index.ts";
import { removes, type Env, type Found, type GuardedHit, type GuardedSet, type Target } from "../policy/index.ts";
import { CATEGORIES } from "../storage/index.ts";

/** What acting needs to know from the rest of the basement. */
export interface Around {
  /** Waits a few seconds for the protected set to be worked out, and says whether it is. */
  ready(): Promise<boolean>;
  /** Looks at the processes again, if that was a while ago. */
  fresh(): void;
  protects(target: Guardable): Mark | null;
  /** What an entry of the protected set is called. */
  nameOf(guardedId: string): string | null;
  /** The folders that are protected. */
  folders(): string[];
}

/** Where the policy works. `data` is compAIny's data folder. */
export const envOf = (home: string, data: string): Env => ({
  home,
  self: { folders: [data], ids: [], pids: [process.pid] },
  categories: Object.fromEntries(
    CATEGORIES.map(({ id, name, tier, method, gated = false }) => [id, { name, tier, gated, pick: method === "trash", toTrash: method === "trash" }]),
  ),
});

export function foundOf(looked: Looked): Found {
  const { action, facts, frees, targets } = looked;
  return {
    targets: targets.map((target): Target => {
      switch (target.kind) {
        case "app": return { kind: "app", bundleId: target.bundleId, name: target.name, ...(target.path && { exe: target.path }), ...(target.pid !== null && { pid: target.pid }), ...(target.startedAt !== null && { startedAt: target.startedAt }) };
        case "process": return { kind: "process", pid: target.pid, startedAt: target.startedAt, name: target.name, ...(target.path && { exe: target.path }) };
        case "path": return target;
        case "startup": return { kind: "startup", label: target.label, name: target.name, path: target.path, ...(target.program && { exe: target.program }) };
        case "snapshot": return { kind: "snapshot", id: target.name };
        case "category": return target;
      }
    }),
    bytes: removes(action) ? (facts.bytes ?? frees ?? 0) : 0,
    ...(facts.ours !== undefined && { byBasement: facts.ours }),
    ...(facts.root !== undefined && { rootOwned: facts.root }),
    ...(facts.platform !== undefined && { partOfMacos: facts.platform }),
    ...(facts.tier === "T2" && { careful: true }),
    ...(facts.orphan !== undefined && { orphan: facts.orphan }),
  };
}

/** What the protected set has to be asked about a target. An app that runs is a process, too. */
function questions({ kind, bundleId, pid, startedAt, exe, path, label }: Target): Guardable[] {
  return [
    ...(kind === "app" && bundleId ? [{ kind: "app" as const, bundleId, ...(exe && { path: exe }) }] : []),
    ...((kind === "app" || kind === "process") && pid !== undefined ? [{ kind: "process" as const, pid, ...(startedAt !== undefined && { startedAt }) }] : []),
    ...(kind === "path" && path ? [{ kind: "path" as const, path }] : []),
    ...(kind === "startup" && label ? [{ kind: "startup" as const, label, ...(path && { plist: path }), ...(exe && { program: exe }) }] : []),
  ];
}

export const guardedSet = (around: Around): GuardedSet => ({
  match: (targets) => {
    const hits = targets.flatMap(questions).flatMap((question): GuardedHit[] => {
      const mark = around.protects(question);
      return mark ? [{ name: around.nameOf(mark.guardedId) ?? "This", reason: mark.reason, guardedId: mark.guardedId }] : [];
    });
    return [...new Map(hits.map((hit) => [hit.guardedId, hit])).values()];
  },
  folders: around.folders(),
});
