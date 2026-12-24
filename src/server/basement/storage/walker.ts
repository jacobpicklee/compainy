// Asks worker.ts, one question after the other, and gives up on it when it gets stuck. The worker
// runs only while there is something to ask.
import { join } from "node:path";
import type { Emptied, Measured } from "./walk.ts";
import type { Question } from "./worker.ts";

export interface Entry {
  name: string;
  folder: boolean;
  link: boolean;
}

/** Looks at folders without holding up the server. */
export interface Walker {
  /** What a file or folder takes. A folder that can't be read, or not in time, says so. */
  measure(path: string, options?: { skip?: string[]; budgetMs?: number }): Promise<Measured>;
  /** What is in a folder. Null when it can't be read. */
  list(path: string): Promise<Entry[] | null>;
  /** Removes what is in exactly this folder, and leaves the folder. */
  empty(path: string, dev: string, ino: string): Promise<Emptied>;
}

const IDLE_MS = 5_000;
const LIST_MS = 3_000;
const EMPTY_MS = 30 * 60_000;
/** How much longer than its budget it may take before it counts as stuck. */
const GRACE_MS = 2_000;

export class FolderWalker implements Walker {
  private child: { ask(question: Question): Promise<string | null>; stop(kill: boolean): void } | null = null;
  private last: Promise<unknown> = Promise.resolve();
  private idle: ReturnType<typeof setTimeout> | null = null;
  /** Folders whose worker is stuck in them. Another would only get stuck too. */
  private stuck = new Set<string>();

  /** `background`: at the lowest priority, for scans. */
  constructor(private background: boolean) {}

  async measure(path: string, { skip = [], budgetMs = 30_000 }: { skip?: string[]; budgetMs?: number } = {}): Promise<Measured> {
    const unread: Measured = { bytes: 0, files: 0, folders: 0, newest: null, partial: true, denied: 1 };
    // The budget starts when it's this question's turn.
    return (await this.ask<Measured>(path, () => ({ do: "measure", path, skip, until: Date.now() + budgetMs }), budgetMs + GRACE_MS)) ?? unread;
  }

  list = (path: string) => this.ask<Entry[]>(path, () => ({ do: "list", path }), LIST_MS);

  async empty(path: string, dev: string, ino: string): Promise<Emptied> {
    return (await this.ask<Emptied>(path, () => ({ do: "empty", path, dev, ino }), EMPTY_MS)) ?? { removed: 0, error: "It couldn't be emptied." };
  }

  stop() {
    if (this.idle) clearTimeout(this.idle);
    this.child?.stop(true);
    this.child = null;
  }

  /** Null when it failed or got stuck. */
  private ask<R>(path: string, question: () => Question, timeoutMs: number): Promise<R | null> {
    const turn = this.last.then(async (): Promise<R | null> => {
      if (this.stuck.has(path)) return null;
      if (this.idle) clearTimeout(this.idle);
      const child = (this.child ??= this.start());
      let timer: ReturnType<typeof setTimeout> | undefined;
      const late = new Promise<"late">((resolve) => (timer = setTimeout(() => resolve("late"), timeoutMs)));
      const line = await Promise.race([child.ask(question()), late]);
      clearTimeout(timer);
      if (line === "late" || line === null) {
        // Killing doesn't help while it waits inside macOS: then it goes once macOS answers.
        this.stuck.add(path);
        child.stop(true);
        if (this.child === child) this.child = null;
        if (line === null) this.stuck.delete(path);
        return null;
      }
      this.idle = setTimeout(() => {
        this.child?.stop(false);
        this.child = null;
      }, IDLE_MS);
      this.idle.unref();
      const reply = JSON.parse(line) as { answer?: R; error?: string };
      return reply.answer ?? null;
    });
    this.last = turn.catch(() => {});
    return turn;
  }

  private start() {
    const command = [process.execPath, join(import.meta.dir, "worker.ts")];
    const child = Bun.spawn(this.background ? ["/usr/sbin/taskpolicy", "-b", ...command] : command, {
      cwd: "/",
      env: { HOME: process.env.HOME ?? "", PATH: "/usr/bin:/bin" },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "ignore",
    });
    child.unref();
    const reader = child.stdout.getReader();
    const decoder = new TextDecoder();
    let rest = "";
    const { stuck } = this;
    let asked = "";
    void child.exited.then(() => stuck.delete(asked));
    return {
      async ask(question: Question): Promise<string | null> {
        asked = question.path;
        child.stdin.write(`${JSON.stringify(question)}\n`);
        child.stdin.flush();
        for (;;) {
          const end = rest.indexOf("\n");
          if (end >= 0) {
            const line = rest.slice(0, end);
            rest = rest.slice(end + 1);
            return line;
          }
          const { done, value } = await reader.read();
          if (done) return null;
          rest += decoder.decode(value, { stream: true });
        }
      },
      stop(kill: boolean) {
        if (kill) child.kill("SIGKILL");
        else child.stdin.end();
      },
    };
  }
}
