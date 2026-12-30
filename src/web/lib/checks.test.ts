import { describe, expect, test } from "bun:test";
import type { Agent, Card, Finding, Role, Task, Verdict } from "../../shared/types.ts";
import { lastWords, openFindings } from "../../shared/verdicts.ts";
import { firstTab, pending, roundsOf, standing } from "./checks.ts";
import { agent, card, company, snapshot, task, turn } from "./fixtures.ts";
import { fromSnapshot } from "./state.ts";

const finding = (what: string): Finding => ({ what, where: "Here", how: "Seen", instead: "Fix it" });
const look = (round: number, role: Role, found: string[] = [], more: Partial<Verdict> = {}): Verdict =>
  ({ round, role, agentId: role, findings: found.map(finding), looked: "All of it.", unchecked: null, at: round * 100, ...more });
const open = (...verdicts: Verdict[]) => openFindings(verdicts).map(({ what }) => what);

describe("what was found", () => {
  test("is settled once the same checker looks again and doesn't bring it up", () => {
    const first = [look(1, "reviewer", ["a", "b"]), look(1, "qa", ["c"])];
    expect(open(...first)).toEqual(["a", "b", "c"]);
    expect(open(...first, look(2, "reviewer"))).toEqual(["c"]);
    expect(open(...first, look(2, "reviewer", ["b"]), look(2, "qa"))).toEqual(["b"]);
  });

  test("stays open after a look at only a merge, whose own findings a look at everything settles", () => {
    const merge = look(2, "reviewer", ["m"], { onlyMerge: true });
    expect(open(look(1, "reviewer", ["a"]), merge)).toEqual(["a", "m"]);
    expect(open(merge, look(3, "reviewer", [], { onlyMerge: true }))).toEqual([]);
    expect(open(merge, look(3, "reviewer"))).toEqual([]);
  });

  test("also counts for what somebody couldn't check", () => {
    const [phone, nothing] = [look(1, "qa", ["a"], { unchecked: "A phone" }), look(2, "qa")];
    expect(lastWords([phone, look(2, "reviewer")]).map(({ unchecked }) => unchecked)).toEqual(["A phone", null]);
    expect(lastWords([phone, nothing])).toEqual([nothing]);
  });

  test("is sorted into rounds, the newest first, each with what became of it", () => {
    const rounds = (...verdicts: Verdict[]) => roundsOf(verdicts).map(({ round, note }) => [round, note]);
    const first = [look(1, "reviewer", ["a", "b"]), look(1, "qa", ["c"])];
    expect(rounds(...first)).toEqual([[1, "3 still open"]]);
    expect(rounds(...first, look(2, "reviewer"))).toEqual([[2, "Found nothing"], [1, "1 still open"]]);
    expect(rounds(...first, look(2, "reviewer"), look(2, "qa", ["c"]))).toEqual([[2, "1 still open"], [1, "Looked at again"]]);
    expect(rounds(...first, look(2, "reviewer"), look(2, "qa"))).toEqual([[2, "Found nothing"], [1, "Settled"]]);
  });
});

describe("how far the checking is", () => {
  const busy = (role: Role, name: string): Agent => agent({ id: role, role, name, activity: { state: "reading", detail: null, cardId: "c1", taskId: null, since: 0 } });
  const say = (more: Partial<Card>, verdicts: Verdict[] = [], agents: Agent[] = []) =>
    standing(card(more), task({ id: "c1", assigneeId: "senior_dev", verdicts }), fromSnapshot(snapshot({ agents: [agent({ id: "senior_dev", role: "senior_dev", name: "Petra" }), ...agents], turns: [turn({ job: "dev.fix", startedAt: 150 })] })));

  test("before and during a round", () => {
    expect(say({ column: "in_progress" })).toBe("Nobody has checked it yet. That starts when the developer hands it in.");
    expect(say({ column: "qa", checking: true })).toBe("The project's own check runs first. Nobody has handed anything in yet.");
    expect(say({ column: "qa" }, [], [busy("qa", "Juno"), busy("reviewer", "Odile"), busy("pm", "Mabel")])).toBe("Juno and Odile are looking at it now. Nobody has handed anything in yet.");
    expect(say({ column: "qa" }, [look(1, "qa", ["a"])], [busy("qa", "Juno")])).toBe("One thing is still open. Juno is looking at it now. Nobody has handed anything in for this round yet.");
    expect(say({ column: "qa" }, [look(2, "qa")], [busy("reviewer", "Odile")])).toBe("Odile is still looking.");
    expect(say({ column: "qa" }, [look(2, "qa")])).toBe("Somebody still has to look.");
  });

  test("after it", () => {
    expect(say({ column: "in_progress" }, [look(1, "qa", ["a", "b"])])).toBe("2 things are still open. It's back with Petra, and is checked again after that.");
    expect(say({ column: "approval" }, [look(1, "qa", ["a"])])).toBe("One thing is still open.");
    expect(say({ column: "approval" }, [look(1, "qa", ["a"]), look(2, "qa")])).toBe("Everything that was found is settled.");
    expect(say({ column: "done" }, [look(1, "qa")])).toBe("Nobody found anything wrong.");
    expect(say({ column: "done" })).toBe("Nobody but the developer checked it.");
  });
});

test("a finished card that's checked once more keeps what was found, and nobody is asked to look again", () => {
  const say = (verdicts: Verdict[], more: Partial<Card> = {}) =>
    standing(card({ column: "qa", merging: true, ...more }), task({ id: "c1", verdicts }), fromSnapshot(snapshot({ turns: [turn({ job: "dev.work", startedAt: 1 })] })));
  const next = "The project's own check runs once more, and then the card is merged.";
  expect(say([look(1, "qa")], { checking: true })).toBe(`Nobody found anything wrong. ${next}`);
  expect(say([look(1, "qa", ["a"])])).toBe(`One thing is still open. ${next}`);
  expect(say([look(1, "qa")], { needsYou: { reason: "failed", text: "The check can't run.", messageId: null } })).toBe("Nobody found anything wrong.");
});

describe("what a card waits for", () => {
  const build = (more: Partial<Card> = {}, status: Task["status"] = "todo") => {
    const mine = card({ id: "c9", number: 9, column: "in_progress", ...more });
    const cards = [mine, card({ id: "a", number: 12, title: "Add a thing", column: "qa" }), card({ id: "b", number: 3, title: "Undo", column: "inbox" }), card({ id: "over", number: 4, column: "deploying" })];
    return pending(mine, fromSnapshot(snapshot({ company: { ...company, defaultBranch: "trunk" }, cards, tasks: [task({ id: "c9", cardId: "c9", status })] })));
  };
  const nobody = "Nobody is busy with it right now.";

  test("is every card that still holds it back, a mock-up too, until somebody builds it", () => {
    expect(build({ waitsFor: ["a", "over"] })).toBe("It waits for card 12, Add a thing, to be finished first.");
    expect(build({ waitsFor: ["a", "b"] })).toBe("It waits for card 3, Undo, and card 12, Add a thing, to be finished first.");
    expect(build({ waitsFor: ["over", "unknown"] })).toBe(nobody);
    expect(build({ waitsFor: ["a"] }, "changes_requested")).toBe(nobody);
    expect(build({ waitsFor: ["a"], column: "design" })).toBe("It waits for card 12, Add a thing, to be finished first.");
    expect(build({ waitsFor: ["a"], column: "pm_review" })).toBe(nobody);
  });

  test("is a card that has to be fixed before anything goes live", () => {
    const say = (fixingDeploy: boolean) => {
      const mine = card({ id: "c9", number: 9, column: "deploying" });
      return pending(mine, fromSnapshot(snapshot({ company, cards: [mine, card({ id: "a", number: 12, title: "Add a thing", column: "in_progress", fixingDeploy })] })));
    };
    expect(say(true)).toBe("You approved it. It goes live together with card 12, Add a thing, which has to be fixed first.");
    expect(say(false)).toBe("You approved it, and it's going live now.");
  });

  test("is the check before it's merged, but only in QA and while nothing is wrong", () => {
    expect(build({ column: "qa", merging: true, checking: true })).toBe("It's ready to be merged. trunk has changed since it was checked, so the project's check runs once more first.");
    expect(build({ column: "in_progress", merging: true })).toBe(nobody);
    expect(build({ column: "qa", checking: true })).toBe("The project's check is running on it now.");
    expect(build({ column: "qa", merging: true, needsYou: { reason: "failed", text: "", messageId: null } })).toBeNull();
    expect(build({ column: "approval" })).toBeNull();
  });
});

describe("a card opens at", () => {
  const first = (column: Card["column"], { verdicts = [] as Verdict[], asks = false, report = true, old = false } = {}) =>
    firstTab(card({ column }), { asks, report, work: old ? undefined : task({ id: "c1", verdicts }) });

  test("the question or problem, wherever it is", () => {
    expect((["pm_review", "qa", "approval", "deploying"] as const).map((column) => first(column, { asks: true }))).toEqual(["needs", "needs", "needs", "needs"]);
  });

  test("the report once it's finished, if there is one", () => {
    expect((["approval", "deploying", "done"] as const).map((column) => first(column))).toEqual(["report", "report", "report"]);
    expect(first("done", { report: false })).toBe("request");
    expect(first("done", { old: true })).toBe("report");
  });

  test("the report again while it's about to be merged", () => {
    expect(firstTab(card({ column: "qa", merging: true }), { asks: false, report: true, work: task({ id: "c1" }) })).toBe("report");
  });

  test("the checks while it's in QA, and while what they found is being fixed", () => {
    expect(first("qa")).toBe("checks");
    expect(first("in_progress", { verdicts: [look(1, "qa", ["a"])] })).toBe("checks");
  });

  test("the request otherwise, also while it's built or the owner wanted something else", () => {
    expect([first("inbox"), first("design"), first("in_progress"), first("cancelled")]).toEqual(["request", "request", "request", "request"]);
    expect(first("in_progress", { verdicts: [look(1, "qa", ["a"]), look(2, "qa")] })).toBe("request");
  });
});
