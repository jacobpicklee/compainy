import { expect, test } from "bun:test";
import { describeCommand, describeTool } from "./activity.ts";

const cwd = "/work/repo";

test("says what each tool is doing", () => {
  expect(describeTool(cwd, "Read", { file_path: `${cwd}/src/app.ts` })).toEqual({ state: "reading", detail: "Reading src/app.ts" });
  expect(describeTool(cwd, "Edit", { file_path: "src/app.ts", new_string: "secret" })).toEqual({ state: "typing", detail: "Editing src/app.ts" });
  expect(describeTool(cwd, "Grep", { pattern: "hunter2", path: "src" })).toEqual({ state: "reading", detail: "Searching in src" });
  expect(describeTool(cwd, "Bash", { command: "bun test" })).toEqual({ state: "running", detail: "Running bun test" });
  expect(describeTool(cwd, "mcp__office__ask_owner", { question: "?" })).toEqual({ state: "talking", detail: "Asking the owner a question" });
  expect(describeTool(cwd, "mcp__office__new_tool", {})).toEqual({ state: "talking", detail: "Using new tool" });
});

test.each([
  ["bun test", "bun test"],
  ["bun run typecheck && bun test", "bun run typecheck"],
  [`cd ${cwd}/app && cargo test -p kitty`, "cargo test"],
  [`${cwd}/node_modules/.bin/tsc --noEmit`, "tsc"],
  [`cat ${cwd}/src/app.ts`, "cat src/app.ts"],
  ["API_KEY=abc123 bun run build", "bun run build"],
  ["npm run test:unit", "npm run test:unit"],
  ["echo my-secret", "echo"],
  ["curl -H 'Authorization: Bearer abc' https://x.com", "curl"],
  ["curl https://user:pass@x.com", "curl"],
  ["mysql -p hunter2", "mysql"],
  ["login ghp_abcdefghijklmnopqrstuv", "login"],
  ["deploy a1b2c3d4e5f6a7b8c9d0", "deploy"],
  ["cat <<EOF\nsecret\nEOF", "cat"],
  ["'weird'", "a command"],
  ["", "a command"],
])("%p is shown as %p", (command, shown) => {
  expect(describeCommand(cwd, command)).toBe(shown);
});
