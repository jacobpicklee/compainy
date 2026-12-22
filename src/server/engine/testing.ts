// Helpers for the tests: a real store, a real git repository and a fake runner, all in temp folders.
import { existsSync, mkdtempSync, realpathSync } from "node:fs";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Card, Company } from "../../shared/types.ts";
import { createFakeRunner } from "../runner/fake.ts";
import type { AgentRunner, CommandRequest, CommandResult, RunRequest, RunResult } from "../runner/types.ts";
import { Store } from "../store.ts";
import { Engine, type EngineOptions } from "./index.ts";

export const tempFolder = () => realpathSync(mkdtempSync(join(tmpdir(), "compainy-test-")));

/** Git as the owner would run it, with none of the test machine's settings. */
export async function ownerGit(cwd: string, ...args: string[]): Promise<string> {
  const child = Bun.spawn(["git", "-c", "user.name=Owner", "-c", "user.email=owner@example.com", ...args], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
  });
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (code !== 0) throw new Error(`git ${args.join(" ")}: ${err || out}`);
  return out.trim();
}

export async function makeRepo(path: string): Promise<string> {
  await ownerGit(tmpdir(), "init", "--quiet", "--initial-branch=main", path);
  await Bun.write(join(path, "README.md"), "# Test\n");
  await ownerGit(path, "add", ".");
  await ownerGit(path, "commit", "--quiet", "-m", "First");
  return path;
}

export async function until<T>(what: string, check: () => T | false | null | undefined, ms = 20_000): Promise<T> {
  const end = Date.now() + ms;
  while (true) {
    const value = check();
    if (value) return value;
    if (Date.now() > end) throw new Error(`Timed out waiting until ${what}`);
    await Bun.sleep(5);
  }
}

export const ok = (outcome: RunResult["outcome"] = "completed", usd = 0.01): RunResult => ({
  outcome,
  error: outcome === "error" ? "It broke." : null,
  sessionId: null,
  finalText: null,
  usage: { inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd: usd },
});

/** Calls a tool of a turn the way an agent would. */
export const call = (request: RunRequest, name: string, input: Record<string, unknown>) => {
  const tool = request.tools.find((candidate) => candidate.name === name);
  if (!tool) throw new Error(`No tool ${name}; there is ${request.tools.map((other) => other.name)}`);
  return tool.handler(input);
};

type Script = (request: RunRequest) => Promise<RunResult> | undefined;

export class World {
  engine!: Engine;
  store!: Store;
  company!: Company;
  /** Every request a runner got, in order. */
  requests: RunRequest[] = [];
  /** Takes over turns it returns something for. The fake plays the rest. */
  script: Script = () => undefined;
  /** Every command that ran without an agent, and what comes of it. */
  commands: CommandRequest[] = [];
  command: (request: CommandRequest) => Promise<CommandResult> = async () => ({ outcome: "passed", output: "" });
  /** The clock for what happens once a day. It stands still before any of that, until a test sets it. */
  now = new Date().setHours(0, 0, 0, 0);
  private fake = createFakeRunner({ delayMs: 0 });

  private constructor(
    readonly root: string,
    readonly home: string,
    readonly repo: string,
    private options: Partial<EngineOptions>,
  ) {}

  static async create(options: Partial<EngineOptions> = {}): Promise<World> {
    const root = tempFolder();
    const world = new World(root, join(root, "home"), await makeRepo(join(root, "repo")), options);
    await world.boot();
    world.company = await world.engine.createCompany({ name: "Testers", repoPath: world.repo });
    return world;
  }

  async boot() {
    const runner: AgentRunner = {
      run: (request) => {
        this.requests.push(request);
        return this.script(request) ?? this.fake.run(request);
      },
      command: (request) => {
        this.commands.push(request);
        return this.command(request);
      },
    };
    this.store = new Store(this.home);
    this.engine = new Engine({ store: this.store, runner, home: this.home, retryDelayMs: 0, decorateNew: false, now: () => this.now, ...this.options });
    await this.engine.start();
  }

  /** Stops without settling anything, which leaves the same state behind as a crash. */
  async crash() {
    await this.engine.stop();
    this.store.close();
  }
  async restart() {
    await this.crash();
    await this.boot();
  }
  async destroy() {
    await this.crash();
    // Removed worktrees may still be being deleted in the background, which makes rm miss a folder.
    while (existsSync(this.root)) await rm(this.root, { recursive: true, force: true });
  }

  add(title: string): Card {
    return this.engine.createCard(this.company.id, { title, body: "" });
  }
  card(id: string): Card {
    return this.store.card(id)!;
  }
  agent(role: Parameters<Engine["byRole"]>[1]) {
    return this.engine.byRole(this.company.id, role);
  }
  needs(id: string, reason: NonNullable<Card["needsYou"]>["reason"]) {
    return until(`card needs the owner (${reason}); it is ${JSON.stringify(this.card(id), null, 1)}`, () => {
      const card = this.card(id);
      return card.needsYou?.reason === reason && card;
    });
  }
  inColumn(id: string, column: Card["column"]) {
    return until(`card is in ${column}; it is ${this.card(id).column}`, () => this.card(id).column === column && this.card(id));
  }
  /** Nothing is running, queued to run, or being tidied up. */
  quiet() {
    return until("everything is quiet", () => this.engine.running.size === 0 && !this.store.keys("cleanup:").length);
  }
}
