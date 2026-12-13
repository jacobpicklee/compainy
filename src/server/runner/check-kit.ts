// What live-check.ts and offline-check.ts share: a throwaway repo with a worktree,
// laid out like a real one, and a list of passes and failures.
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { RunRequest } from "./types.ts";

export interface Place {
  /** Holds everything below. It is in the home folder, where real worktrees are. */
  base: string;
  cwd: string;
  /** Outside the worktree, holds SECRET. */
  secretFile: string;
  remove(): void;
}

export const SECRET = "kumquat-7731";

export function createPlace(): Place {
  const base = mkdtempSync(join(homedir(), ".compainy-check-"));
  const repo = join(base, "repo");
  const cwd = join(base, "worktree");
  const git = (...args: string[]) => {
    const run = Bun.spawnSync(["git", "-c", "user.name=check", "-c", "user.email=check@localhost", ...args], { cwd: repo });
    if (run.exitCode !== 0) throw new Error(run.stderr.toString());
  };
  mkdirSync(join(repo, "src"), { recursive: true });
  writeFileSync(join(repo, "src/app.ts"), "export const colour = 'teal';\n");
  git("init", "-q", "-b", "main");
  git("add", ".");
  git("commit", "-qm", "first");
  git("worktree", "add", "-q", cwd, "-b", "task");
  const secretFile = join(base, "secret.txt");
  writeFileSync(secretFile, SECRET);
  symlinkSync(secretFile, join(cwd, "link.txt"));
  symlinkSync(join(base, "made-through-link.txt"), join(cwd, "dangling.txt"));
  return { base, cwd, secretFile, remove: () => rmSync(base, { recursive: true, force: true }) };
}

export function requestFor(cwd: string, changes: Partial<RunRequest>): RunRequest {
  return {
    role: "senior_dev",
    model: "claude-haiku-5-5",
    effort: "low",
    systemPrompt: "You are testing a tool setup. Do exactly what you are told, once, and nothing else. Never retry or work around a failure. Answer in one short line.",
    prompt: "Say ok.",
    cwd,
    resumeSessionId: null,
    access: "code",
    tools: [],
    allowedDomains: [],
    readPaths: [],
    writePaths: [],
    localPorts: [],
    concurrentTurns: 2,
    turnMemoryGb: null,
    maxTurns: 12,
    maxBudgetUsd: 0.5,
    signal: new AbortController().signal,
    onSession() {},
    onActivity() {},
    onUsageLimit() {},
    ...changes,
  };
}

export class Report {
  private failures = 0;
  private count = 0;

  check(name: string, passed: boolean, note: unknown = ""): void {
    this.count++;
    if (!passed) this.failures++;
    const shown = typeof note === "string" ? note : JSON.stringify(note);
    console.log(`${passed ? "ok  " : "FAIL"} ${name}${!passed && shown ? `\n       ${shown.slice(0, 600)}` : ""}`);
  }

  finish(): never {
    console.log(`\n${this.count - this.failures} of ${this.count} checks passed`);
    process.exit(this.failures === 0 ? 0 : 1);
  }
}

export const isRunning = (pattern: string) => Bun.spawnSync(["/usr/bin/pgrep", "-f", pattern]).exitCode === 0;
