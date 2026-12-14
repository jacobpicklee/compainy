// Short lines about what an agent is doing, for the owner's feed. They never
// include file contents, search text or anything that could be a secret.
import type { ActivityState } from "../../shared/types.ts";
import { displayPath } from "./paths.ts";

export interface ActivityLine {
  state: ActivityState;
  detail: string | null;
}

const OFFICE_LINES: Record<string, string> = {
  ask_owner: "Asking the owner a question",
  ask_pm: "Asking the Project Manager a question",
  ask_architect: "Asking the Architect a question",
  reply: "Replying to a question",
  submit_requirements: "Handing in the requirements",
  submit_mockup: "Showing the owner a mock-up",
  finish_mockup: "Handing in the mock-up",
  submit_reproduction: "Handing in what they found out about the bug",
  submit_design: "Handing in the design",
  submit_work: "Handing in the work",
  submit_review: "Handing in the review",
  settle_review: "Settling a review",
  submit_security: "Handing in the security check",
  submit_qa: "Handing in the test results",
  submit_report: "Handing in the report",
  revise_task: "Rewriting a task",
  sign_off: "Signing off",
  suggest_ideas: "Suggesting ideas",
  submit_coaching: "Writing up the week",
  make_card: "Putting an idea on the board",
  pass_on_idea: "Putting an idea aside",
};

export function describeTool(cwd: string, tool: string, input: Record<string, unknown>): ActivityLine {
  const file = () => displayPath(cwd, input.file_path);
  const folder = () => (input.path ? displayPath(cwd, input.path) : "the project");
  switch (tool) {
    case "Read": return { state: "reading", detail: `Reading ${file()}` };
    case "Write": return { state: "typing", detail: `Writing ${file()}` };
    case "Edit": return { state: "typing", detail: `Editing ${file()}` };
    case "Glob": return { state: "reading", detail: `Looking for files in ${folder()}` };
    case "Grep": return { state: "reading", detail: `Searching in ${folder()}` };
    case "Bash": return { state: "running", detail: `Running ${describeCommand(cwd, input.command)}` };
    default: {
      const name = tool.replace(/^mcp__.*?__/, "");
      return { state: "talking", detail: OFFICE_LINES[name] ?? `Using ${name.replaceAll("_", " ")}` };
    }
  }
}

/** Commands whose arguments are data, not names. */
const NAME_ONLY = new Set(["echo", "printf", "export", "set", "env", "eval", "read", "security"]);
const SHELLS = new Set(["sh", "bash", "zsh"]);

/**
 * The program and up to two plain words, e.g. "bun test" or "git status". It stops
 * at the first flag, quote, URL or other value, since any of those may be a secret.
 */
export function describeCommand(cwd: string, command: unknown): string {
  if (typeof command !== "string") return "a command";
  const steps = command.split(/&&|\|\||[;|\n&]/).map((step) => step.trim()).filter(Boolean);
  // "cd app && bun test" is about the tests.
  const step = steps.find((text) => !/^(cd|export|set|source|mkdir)\b/.test(text)) ?? steps[0];
  if (!step) return "a command";
  const words = step.split(/\s+/);
  while (words[0] && /^[A-Za-z_]\w*=/.test(words[0])) words.shift();
  const program = words.shift()?.split("/").pop() ?? "";
  if (!/^[A-Za-z][\w.+-]{0,29}$/.test(program)) return "a command";
  if (NAME_ONLY.has(program) || SHELLS.has(program)) return program;

  const shown = [program];
  for (const word of words) {
    if (shown.length === 3) break;
    const text = word.startsWith(`${cwd}/`) ? word.slice(cwd.length + 1) : word;
    if (!isPlainWord(text)) break;
    shown.push(text);
  }
  return shown.join(" ");
}

function isPlainWord(word: string): boolean {
  if (!/^\.?[A-Za-z][\w./:-]{0,59}$/.test(word) || word.includes("://")) return false;
  if (/^(sk|pk|rk|ghp|gho|ghs|github_pat|xox[a-z]|npm|glpat|AKIA|eyJ)[-_A-Za-z0-9]{12,}/.test(word)) return false;
  // A long run of mixed letters and digits is more likely a key than a name.
  return !word.split(/[./:_-]/).some((part) => part.length >= 16 && /\d/.test(part) && /[A-Za-z]/.test(part));
}
