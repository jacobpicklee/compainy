// Decides about every tool call before it runs. Anything not allowed here by name
// is refused, so nothing is ever left for a person to approve.
import type { Access } from "./types.ts";
import { CREDENTIAL_FILES } from "./credentials.ts";
import { checkFile, checkPath, checkPattern, type PathCheck } from "./paths.ts";

const READ = ["Read", "Glob", "Grep"];

export const BUILT_IN: Record<Access, string[]> = {
  read: READ,
  docs: [...READ, "Edit", "Write"],
  code: [...READ, "Edit", "Write", "Bash"],
  test: [...READ, "Bash"],
};

const NOT_SEARCHED = [".git", "**/.git/**", ...CREDENTIAL_FILES]
  // Grep splits its filters at spaces.
  .map((pattern) => `!${pattern.replaceAll(" ", "?")}`);

export const OFFICE = "office";
export const officeName = (tool: string) => `mcp__${OFFICE}__${tool}`;

export type Decision =
  | { allow: true; /** Replaces the input, so the tool opens exactly what was checked. */ input?: Record<string, unknown> }
  | { allow: false; reason: string };

export function decide(
  turn: { cwd: string; access: Access; readPaths: string[]; officeTools: string[] },
  tool: string,
  input: Record<string, unknown>,
): Decision {
  if (turn.officeTools.some((name) => officeName(name) === tool)) return { allow: true };
  if (!BUILT_IN[turn.access].includes(tool)) return refuse(`You don't have the ${tool} tool.`);

  switch (tool) {
    case "Read":
      return withPath(input, "file_path", checkFile(turn.cwd, input.file_path, turn.readPaths));
    case "Write":
    case "Edit": {
      const check = checkFile(turn.cwd, input.file_path);
      if (check.ok && turn.access === "docs" && !/\.md$/i.test(check.path)) {
        return refuse("You can only change Markdown files (.md).");
      }
      return withPath(input, "file_path", check);
    }
    case "Glob": {
      const problem = checkPattern(input.pattern);
      return problem ? refuse(problem) : withPath(input, "path", checkPath(turn.cwd, input.path ?? turn.cwd, turn.readPaths));
    }
    case "Grep": {
      const problem = checkPattern(input.glob);
      if (problem) return refuse(problem);
      // Grep skips .git by itself, but not when a filter such as `*` matches it. The
      // last filter wins, so these can't be undone.
      const glob = [input.glob, ...NOT_SEARCHED].filter(Boolean).join(" ");
      return withPath({ ...input, glob }, "path", checkPath(turn.cwd, input.path ?? turn.cwd, turn.readPaths));
    }
    case "Bash":
      if (input.dangerouslyDisableSandbox) return refuse("Commands always run in the sandbox here. Run it without dangerouslyDisableSandbox.");
      return { allow: true };
    default:
      return refuse(`You don't have the ${tool} tool.`);
  }
}

function withPath(input: Record<string, unknown>, key: string, check: PathCheck): Decision {
  return check.ok ? { allow: true, input: { ...input, [key]: check.path } } : refuse(check.reason);
}

function refuse(reason: string): Decision {
  return { allow: false, reason };
}
