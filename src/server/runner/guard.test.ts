import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { decide } from "./guard.ts";
import type { Access } from "./types.ts";

let cwd: string;
beforeAll(() => {
  cwd = realpathSync(mkdtempSync(join(tmpdir(), "guard-")));
  writeFileSync(join(cwd, "app.ts"), "x");
  symlinkSync("app.ts", join(cwd, "notes.md"));
});
afterAll(() => rmSync(cwd, { recursive: true, force: true }));

const ask = (access: Access, tool: string, input: Record<string, unknown> = {}) =>
  decide({ cwd, access, readPaths: [], officeTools: ["submit_work"] }, tool, input);

test("each role only has its own tools", () => {
  const may = (access: Access) =>
    (["Read", "Edit", "Write", "Bash"] as const).filter((tool) =>
      ask(access, tool, tool === "Bash" ? { command: "ls" } : { file_path: "README.md" }).allow);
  expect(may("read")).toEqual(["Read"]);
  expect(may("docs")).toEqual(["Read", "Edit", "Write"]);
  expect(may("code")).toEqual(["Read", "Edit", "Write", "Bash"]);
  expect(may("test")).toEqual(["Read", "Bash"]);
});

test("unknown tools are refused, and only this turn's office tools are allowed", () => {
  expect(ask("code", "mcp__office__submit_work").allow).toBe(true);
  for (const tool of ["mcp__office__submit_qa", "mcp__other__submit_work", "submit_work", "Task", "WebFetch", "Monitor", "NotebookEdit"]) {
    expect(ask("code", tool).allow).toBe(false);
  }
});

test("docs only changes Markdown, judged by the real file", () => {
  expect(ask("docs", "Write", { file_path: "docs/PLAN.md" }).allow).toBe(true);
  for (const file_path of ["app.ts", "notes.md", "x.md.ts", "README"]) {
    expect(ask("docs", "Edit", { file_path }).allow).toBe(false);
  }
});

test("tools get the path that was checked", () => {
  expect(ask("code", "Read", { file_path: "notes.md", limit: 5 })).toEqual({
    allow: true, input: { file_path: join(cwd, "app.ts"), limit: 5 },
  });
  expect(ask("read", "Glob", { pattern: "*.ts" })).toEqual({ allow: true, input: { pattern: "*.ts", path: cwd } });
});

test("Grep never searches .git, whatever filter it is given", () => {
  for (const glob of [undefined, "*", ".gi?"]) {
    const decision = ask("read", "Grep", { pattern: "x", ...(glob ? { glob } : {}) });
    expect(decision.allow && String(decision.input?.glob)).toContain("!.git !**/.git/**");
  }
});

test("a command can't ask to leave the sandbox", () => {
  expect(ask("code", "Bash", { command: "ls", dangerouslyDisableSandbox: true }).allow).toBe(false);
});
