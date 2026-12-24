// The admin password and what may be done with it. It comes in as bytes, goes to sudo's standard
// input and nowhere else, and is overwritten afterwards. Every single command is given with it
// anew: `-k` makes sudo neither use nor keep a login of its own.
//
// What can't be overwritten: the copies the web server's own buffers and the pipe to sudo held for
// a moment, and the text field in the browser.
import { inspect } from "node:util";
import { withInput } from "./system.ts";
import { clean, count } from "./words.ts";

const WRONG_BEFORE_LOCK = 3;
const LOCK_MS = 15 * 60_000;
const CHECK_MS = 10_000;
/** The longest a password is kept, whatever happens. */
const HOLD_MS = 5 * 60_000;
const NOT_ADMIN_MS = 60 * 60_000;
const MAX_PASSWORD = 1024;
const TRUE = "/usr/bin/true";

/** Holds the password and can't be printed, logged or put into JSON. */
export class Password {
  #bytes: Uint8Array;

  /** Takes the bytes over: the ones given are overwritten at once. */
  constructor(bytes: Uint8Array) {
    // With the line end that sudo waits for.
    this.#bytes = new Uint8Array(bytes.length + 1);
    this.#bytes.set(bytes);
    this.#bytes[bytes.length] = 10;
    bytes.fill(0);
  }

  get usable(): boolean {
    const typed = this.#bytes.subarray(0, -1);
    return typed.length > 0 && typed.length <= MAX_PASSWORD && !typed.some((byte) => byte === 0 || byte === 10 || byte === 13);
  }

  /** The password with a line end, for a pipe. Never keep it. */
  line<R>(use: (bytes: Uint8Array) => R): R {
    return use(this.#bytes);
  }

  isIn(output: Uint8Array): boolean {
    const typed = Buffer.from(this.#bytes.buffer, 0, this.#bytes.length - 1);
    return typed.length > 0 && Buffer.from(output.buffer, output.byteOffset, output.byteLength).includes(typed);
  }

  forget() {
    this.#bytes.fill(0);
  }

  toString = () => "[password]";
  toJSON = () => "[password]";
  [inspect.custom] = () => "[password]";
}

export interface SudoAnswer {
  exitCode: number;
  stdout: Uint8Array;
  stderr: Uint8Array;
  timedOut: boolean;
}

/** Starts sudo with these arguments. Without a password its input is empty. */
export type SudoRunner = (args: string[], password: Password | null, options: { timeoutMs: number; maxOutput: number }) => Promise<SudoAnswer>;

export interface LockState {
  /** Wrong passwords in a row. */
  wrong: number;
  lockedUntil: number | null;
}

/** Keeps the count where a restart doesn't reset it. When it throws, admin actions count as locked. */
export interface LockStore {
  load(): LockState | null;
  save(state: LockState): void;
}

export type Unlocked =
  | { ok: true; session: SudoSession }
  | {
      ok: false;
      /** `no password needed`: sudo asks for none on this Mac, so typing one would prove nothing. */
      why: "locked" | "wrong" | "unusable" | "no password needed" | "not an admin" | "timeout" | "failed";
      /** For the owner. */
      said: string;
      wrong?: number;
      lockedUntil?: number;
    };

export class SudoRefused extends Error {
  constructor(
    readonly why: "password" | "timeout",
    message: string,
  ) {
    super(message);
  }
}

export interface SudoSession {
  /** Runs one command as root. Refuses whatever isn't on the list of admin commands. */
  run(command: string[], timeoutMs: number): Promise<{ exitCode: number; stdout: string; stderr: string }>;
  /** Overwrites the password. Always call it. */
  close(): Promise<void>;
}

const WRONG = /incorrect password attempt|sorry, try again|no password was provided/i;
const NOT_ADMIN = /is not in the sudoers file|not allowed to execute|may not run sudo/i;
/** From sudo itself, not from the command it ran. */
const AUTH = /^sudo: .*(incorrect password attempt|no password was provided|a password is required|authentication)/im;

export class Sudo {
  private notAdminUntil = 0;
  /** Set when the count couldn't be saved, so the lock holds at least until a restart. */
  private broken = false;

  constructor(
    private options: {
      run: SudoRunner;
      store: LockStore;
      /** Whether a command is one of the admin commands: see commands.ts. */
      allowed: (command: string[]) => boolean;
      now?: () => number;
    },
  ) {}

  /** Checks the password with a command that can't fail by itself. Takes the bytes over and overwrites them. */
  async unlock(typed: Uint8Array): Promise<Unlocked> {
    const password = new Password(typed);
    let kept = false;
    try {
      const refused = this.refusal(password);
      if (refused) return refused;
      // First without it. If that works, sudo would never read it, and it would go to the command.
      const free = await this.options.run(["-n", "-k", "--", TRUE], null, { timeoutMs: CHECK_MS, maxOutput: 1024 });
      if (free.timedOut) return { ok: false, why: "timeout", said: "sudo didn't answer in time. Try again." };
      if (free.exitCode === 0) {
        return {
          ok: false,
          why: "no password needed",
          said: "sudo asks for no password on this Mac, so a password can't prove that it's you. Admin actions stay off until sudo asks for one again.",
        };
      }
      const answer = await this.options.run(["-k", "-S", "-p", "", "--", TRUE], password, { timeoutMs: CHECK_MS, maxOutput: 1024 });
      await this.drop();
      const said = this.words(answer.stderr, password);
      if (answer.timedOut) return { ok: false, why: "timeout", said: "sudo didn't answer in time. Try again." };
      if (answer.exitCode === 0) {
        // Not saved, not trusted: otherwise the count could be reset without anybody knowing.
        if (!this.save({ wrong: 0, lockedUntil: null })) return this.locked(null);
        kept = true;
        return { ok: true, session: this.session(password) };
      }
      if (WRONG.test(said)) return this.countWrong();
      if (NOT_ADMIN.test(said)) {
        this.notAdminUntil = this.now() + NOT_ADMIN_MS;
        return { ok: false, why: "not an admin", said: "This account may not use sudo, so admin actions can't run." };
      }
      return { ok: false, why: "failed", said: `sudo failed: ${clean(said.trim(), 200) || `it ended with ${answer.exitCode}`}` };
    } finally {
      if (!kept) password.forget();
    }
  }

  /** Whether admin actions are locked now, for the room. */
  state(): LockState {
    const state = this.load();
    if (!state) return { wrong: WRONG_BEFORE_LOCK, lockedUntil: this.now() + LOCK_MS };
    return state.lockedUntil !== null && state.lockedUntil <= this.now() ? { wrong: 0, lockedUntil: null } : state;
  }

  private now = () => (this.options.now ?? Date.now)();

  private load(): LockState | null {
    if (this.broken) return null;
    try {
      return this.options.store.load() ?? { wrong: 0, lockedUntil: null };
    } catch {
      return null;
    }
  }

  private save(state: LockState): boolean {
    try {
      this.options.store.save(state);
      return true;
    } catch {
      this.broken = true;
      return false;
    }
  }

  private locked(until: number | null): Unlocked {
    if (until === null) return { ok: false, why: "locked", said: "The count of wrong passwords can't be read or saved, so admin actions are locked." };
    const minutes = Math.max(1, Math.ceil((until - this.now()) / 60_000));
    return { ok: false, why: "locked", said: `Three wrong passwords in a row. Admin actions are locked for ${count(minutes, "more minute")}.`, wrong: WRONG_BEFORE_LOCK, lockedUntil: until };
  }

  private refusal(password: Password): Unlocked | null {
    const state = this.load();
    if (!state) return this.locked(null);
    if (state.lockedUntil !== null && state.lockedUntil > this.now()) return this.locked(state.lockedUntil);
    if (this.notAdminUntil > this.now()) return { ok: false, why: "not an admin", said: "This account may not use sudo, so admin actions can't run." };
    if (!password.usable) return { ok: false, why: "unusable", said: "Type the admin password, on one line." };
    return null;
  }

  private countWrong(): Unlocked {
    const before = this.load();
    // After a lock ran out the count starts again.
    const wrong = (before && before.lockedUntil === null ? before.wrong : 0) + 1;
    const lockedUntil = wrong >= WRONG_BEFORE_LOCK ? this.now() + LOCK_MS : null;
    if (!before || !this.save({ wrong, lockedUntil })) return this.locked(null);
    if (lockedUntil !== null) return this.locked(lockedUntil);
    return { ok: false, why: "wrong", said: `That password is wrong (${wrong} of ${WRONG_BEFORE_LOCK}).`, wrong };
  }

  /** What sudo printed, unless the password is in it. It never is, but looking costs nothing. */
  private words = (output: Uint8Array, password: Password): string => (password.isIn(output) ? "[left out]" : Buffer.from(output).toString("utf8"));

  /** Forgets a login sudo may have kept. Needs no password. */
  private async drop() {
    await this.options.run(["-k"], null, { timeoutMs: 5_000, maxOutput: 1024 }).catch(() => {});
  }

  private session(password: Password): SudoSession {
    let open = true;
    const close = async () => {
      if (!open) return;
      open = false;
      clearTimeout(timer);
      password.forget();
      await this.drop();
    };
    const timer = setTimeout(() => void close(), HOLD_MS);
    timer.unref?.();
    return {
      close,
      run: async (command, timeoutMs) => {
        if (!open) throw new SudoRefused("timeout", "The admin password was already forgotten. Approve it again.");
        if (!this.options.allowed(command)) throw new Error("That isn't one of the admin commands.");
        const answer = await this.options.run(["-k", "-S", "-p", "", "--", ...command], password, { timeoutMs, maxOutput: 2 << 20 });
        // Read before anything is waited for: closing overwrites what it is compared with.
        const [stdout, stderr] = [this.words(answer.stdout, password), this.words(answer.stderr, password)];
        await this.drop();
        if (answer.timedOut) throw new SudoRefused("timeout", `${command[0]} didn't end in time. It may still be running.`);
        if (answer.exitCode === 1 && AUTH.test(stderr)) {
          this.countWrong();
          await close();
          throw new SudoRefused("password", "sudo refused the password halfway.");
        }
        return { exitCode: answer.exitCode, stdout, stderr };
      },
    };
  }
}

/** The real one. */
export function sudoRunner(program = "/usr/bin/sudo", graceMs = 3_000): SudoRunner {
  return async (args, password, { timeoutMs, maxOutput }) => {
    const start = (stdin: number | "ignore") =>
      Bun.spawn([program, ...args], {
        cwd: "/",
        // Nothing else, so its messages are in English.
        env: { PATH: "/usr/bin:/bin:/usr/sbin:/sbin", LC_ALL: "C" },
        stdin,
        stdout: "pipe",
        stderr: "pipe",
      });
    const child = password ? password.line((bytes) => withInput(bytes, start)) : start("ignore");
    const output = Promise.all([first(child.stdout, maxOutput), first(child.stderr, 4096), child.exited]);
    let timedOut = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise<null>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        // sudo passes this on to the command.
        child.kill("SIGTERM");
        timer = setTimeout(() => {
          child.kill("SIGKILL");
          // Root's process may not be ours to stop, so it isn't waited for either.
          resolve(null);
        }, graceMs);
      }, timeoutMs);
    });
    const ended = await Promise.race([output, late]);
    clearTimeout(timer);
    const [stdout, stderr, exitCode] = ended ?? [new Uint8Array(), new Uint8Array(), -1];
    return { stdout, stderr, exitCode: timedOut ? -1 : exitCode, timedOut };
  };
}

/** The first `max` bytes. Reads on to the end, so the program never waits for somebody to read. */
export async function first(stream: ReadableStream<Uint8Array>, max: number): Promise<Uint8Array> {
  const parts: Uint8Array[] = [];
  let length = 0;
  for await (const chunk of stream) {
    if (length < max) parts.push(chunk.subarray(0, max - length));
    length += chunk.length;
  }
  return Buffer.concat(parts);
}
