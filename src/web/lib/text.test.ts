import { expect, test } from "bun:test";
import type { Role } from "../../shared/types.ts";
import { agent } from "./fixtures.ts";
import { jobsOf, size } from "./text.ts";

test("the team page lists both developers, and the jobs that somebody can be hired for", () => {
  const person = (id: string, role: Role, more = {}) => agent({ id, role, name: id, ...more });
  const list = (...agents: Parameters<typeof jobsOf>[0]) => jobsOf(agents).map(({ role, agent }) => [role, agent?.name]);
  const team = [person("Mabel", "pm"), person("Petra", "senior_dev"), person("Juno", "qa"), person("Osric", "janitor", { away: true }), person("Cornelis", "senior_dev")];
  expect(list(...team)).toEqual([["pm", "Mabel"], ["senior_dev", "Petra"], ["senior_dev", "Cornelis"], ["qa", "Juno"], ["reviewer", undefined], ["uiux", undefined], ["janitor", undefined]]);
  const keys = jobsOf(team).map(({ key }) => key);
  expect(new Set(keys).size).toBe(keys.length);
  // What's chosen and unsaved is known by its key, so hiring somebody doesn't change it.
  expect(jobsOf([...team, person("Odile", "reviewer")]).map(({ key }) => key)).toEqual(keys);
});

test("sizes are short", () => {
  expect([0, 400_000, 1_000_000, 320_400_000, 999_600_000, 1_440_000_000, 20_000_000_000, 123_456_000_000].map(size)).toEqual([
    "less than 1 MB", "less than 1 MB", "1 MB", "320 MB", "1 GB", "1.4 GB", "20 GB", "123.5 GB",
  ]);
});
