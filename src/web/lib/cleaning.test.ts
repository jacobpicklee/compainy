import { afterAll, expect, spyOn, test } from "bun:test";
import type { CleaningRule } from "../../shared/types.ts";
import { company } from "./fixtures.ts";

Object.assign(globalThis, { location: { hostname: "127.0.0.1" } });
const { api } = await import("./api.ts");
const { changeRules, when } = await import("./cleaning.ts");
const companies = spyOn(api, "companies"), update = spyOn(api, "updateCompany");
afterAll(() => {
  companies.mockRestore();
  update.mockRestore();
  Reflect.deleteProperty(globalThis, "location");
});

const rule = (more: Partial<CleaningRule> = {}): CleaningRule => ({ path: "target/debug", keep: 0, days: 0, overGb: null, ...more });

test("a rule reads as a sentence", () => {
  expect([
    rule(), rule({ days: 1 }), rule({ keep: 1 }), rule({ days: 7, keep: 2 }), rule({ overGb: 20 }), rule({ days: 7, overGb: 1.5 }), rule({ keep: 3, overGb: 20 }), rule({ days: 7, keep: 2, overGb: 20 }),
  ].map(when)).toEqual([
    "everything",
    "what hasn't changed for 1 day",
    "everything except the newest one",
    "what hasn't changed for 7 days, except the newest 2",
    "when target is over 20 GB",
    "what hasn't changed for 7 days, when target is over 1.5 GB",
    "everything except the newest 3, when target is over 20 GB",
    "what hasn't changed for 7 days, except the newest 2, when target is over 20 GB",
  ]);
});

test("a new rule goes on the list as the server has it, not as this window last saw it", async () => {
  const elsewhere = rule({ path: "dist/*" });
  const saved = { ...company, settings: { ...company.settings, cleaning: [elsewhere] } };
  companies.mockResolvedValueOnce([{ company: { ...company, id: "other" } }, { company: saved }].map((one) => ({ ...one, agents: [], openCards: 0, needsYou: 0, todayUsd: 0 })));
  update.mockResolvedValueOnce(saved);
  await changeRules("co", (rules) => [...rules, rule()]);
  expect(update).toHaveBeenLastCalledWith("co", { settings: { cleaning: [elsewhere, rule()] } });
});

test("nothing is saved when the server's list can't be read", async () => {
  update.mockClear();
  companies.mockRejectedValueOnce(new Error("Can't reach compAIny."));
  await expect(changeRules("co", () => [])).rejects.toThrow("Can't reach compAIny.");
  expect(update).not.toHaveBeenCalled();
});
