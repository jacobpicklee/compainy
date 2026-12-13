import { expect, test } from "bun:test";
import { agentMessage, biggestOf, GB, limitsFor, ownerMessage, verdict, type Stop } from "./limits.ts";

const limits = limitsFor(16 * GB, 2, null);
const use = (root: string, gb: number, processes = 5) => ({ root, bytes: gb * GB, processes });
const judge = (changes: Partial<Parameters<typeof verdict>[0]>) => {
  const found = verdict({ mine: "a", uses: [], limits, critical: false, late: false, disk: { free: 100 * GB, written: 0 }, ...changes });
  return found && `${found.root} ${found.reason}`;
};

test("limits follow the Mac's memory, the number of turns and the owner's choice", () => {
  expect([limits.turnBytes, limits.allBytes]).toEqual([6 * GB, 10 * GB]);
  expect(limitsFor(16 * GB, 1, null).turnBytes).toBe(8 * GB);
  expect(limitsFor(64 * GB, 3, null).turnBytes).toBe(24 * GB);
  expect(limitsFor(16 * GB, 2, 3).turnBytes).toBe(3 * GB);
  // A choice the Mac can't bear is cut, and one turn may always use what it was given.
  const greedy = limitsFor(16 * GB, 2, 500);
  expect([greedy.turnBytes, greedy.allBytes]).toEqual([12 * GB, 12 * GB]);
});

test("a turn is stopped for its own use", () => {
  expect(judge({ uses: [use("a", 5.9)] })).toBeNull();
  expect(judge({ uses: [use("a", 6.1)] })).toBe("a turn");
  expect(judge({ uses: [use("a", 1, 501)] })).toBe("a processes");
  expect(judge({ uses: [use("a", 1)], disk: { free: 5 * GB, written: 2 * GB } })).toBe("a disk");
  expect(judge({ uses: [use("a", 1)], disk: { free: 5 * GB, written: 0 } })).toBeNull();
});

test("the biggest turn is stopped for what all use, by its own guardian first", () => {
  const uses = [use("a", 4), use("b", 5), use("c", 2)];
  expect(judge({ uses })).toBeNull();
  expect(judge({ uses, mine: "b" })).toBe("b all");
  expect(judge({ uses, late: true })).toBe("b all");
  expect(judge({ uses: [use("a", 1), use("b", 2)], mine: "b", critical: true })).toBe("b critical");
  // Something of the owner's is the cause.
  expect(judge({ uses: [use("a", 0.3)], critical: true })).toBeNull();
  expect(judge({ critical: true, late: true })).toBeNull();
});

test("the messages name the biggest, by count and size", () => {
  const processes = [...Array.from({ length: 212 }, (_, pid) => ({ pid, name: "chrome-headless-shell", bytes: GB / 16, written: 0 })), { pid: 900, name: "python3.9", bytes: GB / 8, written: 0 }];
  const stop: Stop = { at: 0, reason: "turn", bytes: 13.4 * GB, limit: 6 * GB, processes: 213, top: biggestOf(processes, "bytes") };
  expect(agentMessage(stop, 2)).toContain("used 13.4 GB of memory, and one turn may use 6 GB. Running at that moment: 212 x chrome-headless-shell, 13.3 GB; 1 x python3.9, 128 MB.");
  expect(agentMessage(stop, 2)).toContain("2 more times");
  expect(agentMessage(stop, 1)).toContain("once more");
  expect(ownerMessage(stop)).toContain("more than the 6 GB of memory one agent may use (212 x chrome-headless-shell");
  expect(biggestOf([...processes, { pid: 901, name: "big", bytes: 99 * GB, written: 0 }], "count")[0]!.name).toBe("chrome-headless-shell");
});
