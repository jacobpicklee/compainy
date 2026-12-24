// Starts helper.swift, the small program that does what only AppKit can: running apps, quitting
// and opening them, the Trash, the lock screen, and who signed a file. Built once with the Command
// Line Tools' Swift, started when it is first needed, and stopped with the server.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync } from "node:fs";
import { join } from "node:path";
import { messageOf } from "../../errors.ts";

export interface RunningApp {
  pid: number;
  /** Microseconds since 1970. With the pid, says which process this is. */
  startedUs: number;
  bundleId: string | null;
  name: string;
  /** `background` ones have no window, no menu and no place in the Dock. */
  kind: "app" | "menu bar" | "background";
  path: string | null;
  front: boolean;
  hidden: boolean;
  launchedAt: number;
}

export interface AppInstance {
  pid: number;
  startedUs: number;
  bundleId: string;
}

export interface Stopped {
  /**
   * `still running`: it didn't go in time, perhaps because it asks about unsaved work. Nothing is
   * pressed. `refused`: macOS didn't pass the request on. `gone`: it had quit before.
   */
  state: "quit" | "still running" | "refused" | "gone";
  waitedMs: number;
}

export interface Signer {
  signed: boolean;
  team: string | null;
  /** Part of macOS. */
  platform: boolean;
  /** Signed by Apple itself. */
  apple: boolean;
}

/** What the helper can do. Tests use a pretend one. */
export interface MacHelper {
  apps(): Promise<RunningApp[]>;
  /** Where the app with this id is, or null when none is installed. */
  installed(bundleId: string): Promise<string | null>;
  quit(app: AppInstance, timeoutMs: number): Promise<Stopped>;
  /** Its unsaved work is lost. */
  forceQuit(app: AppInstance, timeoutMs: number): Promise<Stopped>;
  launch(bundleId: string, background: boolean): Promise<{ pid: number; startedUs: number }>;
  /** Returns where it went, for putting it back. */
  trash(path: string): Promise<string | null>;
  signer(path: string): Promise<Signer>;
  /** Null where macOS doesn't tell. */
  screen(): Promise<{ locked: boolean | null; idleSeconds: number | null }>;
}

export class HelperMissing extends Error {}

const SOURCE = join(import.meta.dir, "helper.swift");
const NO_SWIFT =
  "This needs a small helper program that is built with Apple's Command Line Tools, and they aren't installed. Run `xcode-select --install` in the Terminal, then try again.";

async function output(command: string[]): Promise<string | null> {
  const child = Bun.spawn(command, { stdin: "ignore", stdout: "pipe", stderr: "ignore" });
  const text = await new Response(child.stdout).text();
  return (await child.exited) === 0 ? text.trim() : null;
}

/**
 * How to run the compiler, or null without the tools. Asks first: `/usr/bin/swiftc` always exists,
 * and opens a window to install them. Through `xcrun`, which also finds the SDK.
 */
async function findSwift(): Promise<string[] | null> {
  const tools = await output(["/usr/bin/xcode-select", "-p"]);
  if (!tools || !existsSync(tools)) return null;
  return (await output(["/usr/bin/xcrun", "-f", "swiftc"])) ? ["/usr/bin/xcrun", "swiftc"] : null;
}

/** Builds the helper unless this version of it is there already. Returns where it is. */
export async function buildHelper(folder: string, swift: () => Promise<string[] | null> = findSwift): Promise<string> {
  const name = `helper-${createHash("sha256").update(readFileSync(SOURCE)).digest("hex").slice(0, 16)}`;
  const path = join(folder, name);
  if (existsSync(path)) return path;
  const compiler = await swift();
  if (!compiler) throw new HelperMissing(NO_SWIFT);
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  // Renamed when it's complete, so a build that was cut off is never started.
  const fresh = join(folder, `building-${process.pid}`);
  const child = Bun.spawn([...compiler, "-O", "-o", fresh, SOURCE], { stdin: "ignore", stdout: "ignore", stderr: "pipe" });
  const errors = await new Response(child.stderr).text();
  if ((await child.exited) !== 0) {
    rmSync(fresh, { force: true });
    throw new HelperMissing(`The basement's helper couldn't be built with Swift: ${errors.trim().slice(0, 500)}`);
  }
  renameSync(fresh, path);
  for (const old of readdirSync(folder)) if (old.startsWith("helper-") && old !== name) rmSync(join(folder, old), { force: true });
  return path;
}

interface Waiting {
  resolve(answer: unknown): void;
  reject(error: Error): void;
  timer: ReturnType<typeof setTimeout>;
}

const ANSWER_MS = 10_000;
const MAX_STARTS = 5;
const STARTS_WITHIN_MS = 60_000;

export class Helper implements MacHelper {
  private child: ReturnType<typeof this.spawn> | null = null;
  private starting: Promise<ReturnType<typeof this.spawn>> | null = null;
  private waiting = new Map<number, Waiting>();
  private starts: number[] = [];
  private next = 1;
  private stopped = false;

  /** `command` returns what to start, and builds it first when it must. */
  constructor(private command: () => Promise<string[]>) {}

  static in(folder: string): Helper {
    return new Helper(async () => [await buildHelper(folder)]);
  }

  /** Builds and starts it, for a server that wants to know early. Throws `HelperMissing` when it can't be built. */
  hello = () => this.ask<{ pid: number; footprint: number }>("hello", {});

  apps = async () => (await this.ask<{ apps: RunningApp[] }>("apps", {})).apps;
  installed = async (bundleId: string) => (await this.ask<{ path: string | null }>("installed", { bundleId })).path;
  quit = (app: AppInstance, timeoutMs: number) => this.ask<Stopped>("quit", { ...app, timeoutMs }, timeoutMs + ANSWER_MS);
  forceQuit = (app: AppInstance, timeoutMs: number) => this.ask<Stopped>("force quit", { ...app, timeoutMs }, timeoutMs + ANSWER_MS);
  launch = (bundleId: string, background: boolean) => this.ask<{ pid: number; startedUs: number }>("launch", { bundleId, background }, 30_000);
  // Long, because a move to the Trash of another disk copies everything.
  trash = async (path: string) => (await this.ask<{ path: string | null }>("trash", { path }, 10 * 60_000)).path;
  signer = (path: string) => this.ask<Signer>("signer", { path });
  screen = () => this.ask<{ locked: boolean | null; idleSeconds: number | null }>("screen", {});

  async stop(): Promise<void> {
    this.stopped = true;
    const child = this.child ?? (await this.starting?.catch(() => null));
    if (!child) return;
    // It ends by itself when its input closes.
    child.stdin.end();
    const late = setTimeout(() => child.kill("SIGKILL"), 2_000);
    await child.exited;
    clearTimeout(late);
  }

  private spawn(command: string[]) {
    const child = Bun.spawn(command, { stdin: "pipe", stdout: "pipe", stderr: "ignore", env: { HOME: process.env.HOME ?? "", PATH: "/usr/bin:/bin" } });
    void this.listen(child.stdout);
    void child.exited.then(() => {
      if (this.child === child) this.child = null;
      // Whatever was asked may or may not have happened, so nothing is asked again by itself.
      for (const id of [...this.waiting.keys()]) this.settle(id)?.reject(new Error("The basement's helper stopped before it answered."));
    });
    return child;
  }

  private async start() {
    if (this.stopped) throw new Error("The basement's helper is stopped.");
    if (this.child) return this.child;
    this.starting ??= (async () => {
      this.starts = this.starts.filter((at) => at > Date.now() - STARTS_WITHIN_MS);
      if (this.starts.length >= MAX_STARTS) throw new Error("The basement's helper keeps stopping. It is tried again in a minute.");
      const command = await this.command();
      if (this.stopped) throw new Error("The basement's helper is stopped.");
      this.starts.push(Date.now());
      return (this.child = this.spawn(command));
    })().finally(() => (this.starting = null));
    return this.starting;
  }

  private async ask<R>(what: string, fields: Record<string, unknown>, timeoutMs = ANSWER_MS): Promise<R> {
    const child = await this.start();
    const id = this.next++;
    return new Promise<R>((resolve, reject) => {
      const timer = setTimeout(() => this.settle(id)?.reject(new Error("The basement's helper didn't answer in time.")), timeoutMs);
      this.waiting.set(id, { resolve: resolve as Waiting["resolve"], reject, timer });
      try {
        child.stdin.write(`${JSON.stringify({ ...fields, id, do: what })}\n`);
        child.stdin.flush();
      } catch (error) {
        this.settle(id)?.reject(new Error(`The basement's helper can't be asked: ${messageOf(error)}`));
      }
    });
  }

  private settle(id: number): Waiting | undefined {
    const waiting = this.waiting.get(id);
    if (waiting) clearTimeout(waiting.timer);
    this.waiting.delete(id);
    return waiting;
  }

  private async listen(stream: ReadableStream<Uint8Array>) {
    const decoder = new TextDecoder();
    let rest = "";
    for await (const chunk of stream) {
      const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
      rest = lines.pop()!;
      for (const line of lines) {
        try {
          const { id, answer, error } = JSON.parse(line) as { id: number; answer?: unknown; error?: string };
          const waiting = this.settle(id);
          if (error !== undefined) waiting?.reject(new Error(error));
          else waiting?.resolve(answer);
        } catch {
          // Not an answer, such as a warning a framework printed.
        }
      }
    }
  }
}
