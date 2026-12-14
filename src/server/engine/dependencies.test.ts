import { expect, test } from "bun:test";
import { compare } from "./dependencies.ts";

const found = (name: string, version: string, ...ids: string[]) => ({
  package: { name, version, ecosystem: "npm" },
  groups: ids.map((id) => ({ ids: [id], aliases: [`CVE-${id}`, id], max_severity: "" })),
  vulnerabilities: ids.map((id) => ({ id, summary: `About ${id}` })),
});

test("only vulnerabilities that weren't there before count as added", () => {
  const text = compare(
    {
      results: [
        { source: { path: "/t/before/0/bun.lock" }, packages: [found("kept", "1.0", "A"), found("gone", "1.0", "B")] },
        // An update that leaves one hole in, and brings another.
        { source: { path: "/t/after/0/bun.lock" }, packages: [found("kept", "1.1", "A", "C"), found("new", "2.0", "A")] },
      ],
    },
    "/t/before",
  );
  expect(text).toBe("Known vulnerabilities it adds: 2. These files had 2 before.\n\n- kept 1.1: CVE-C, C. About C\n- new 2.0: CVE-A, A. About A");
});

test("says so when there is nothing", () => {
  expect(compare({ results: [] }, "/t/before")).toBe("Known vulnerabilities it adds: 0. These files had 0 before.");
});
