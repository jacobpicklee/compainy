// A pretend Mac for the tests: real files in a temporary folder, everything else made up. Its
// sudo only ever runs mkdir and mv, and only in that folder.
import { existsSync, mkdirSync, mkdtempSync, realpathSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { MacHelper, RunningApp, Signer, Stopped } from "../helper/index.ts";
import { FolderWalker, type InstalledApp, type Leftover, type StorageItem } from "../storage/index.ts";
import { Cage } from "./cage.ts";
import { Hands } from "./index.ts";
import type { LockState, SudoRunner } from "./sudo.ts";
import type { ProcessInfo } from "./system.ts";
import type { Mac, Ran } from "./types.ts";

export const NOW = Date.UTC(2026, 11, 24, 12);
export const PASSWORD = "correct horse";
export const typed = (text = PASSWORD) => new Uint8Array(Buffer.from(text));
const ME = process.getuid!();

export function pretendMac({ dryRun = false } = {}) {
  const top = realpathSync(mkdtempSync(join(tmpdir(), "hands-")));
  const [home, library] = [join(top, "home"), join(top, "Library")];
  const data = join(home, ".compainy");
  for (const folder of [data, join(home, ".Trash"), join(home, "Library/LaunchAgents"), join(library, "LaunchDaemons"), join(library, "PrivilegedHelperTools"), join(library, "Application Support")]) {
    mkdirSync(folder, { recursive: true });
  }
  const state = {
    apps: [] as RunningApp[],
    processes: new Map<number, ProcessInfo>(),
    installed: [] as InstalledApp[],
    signers: new Map<string, Partial<Signer>>(),
    leftovers: [] as Leftover[],
    scanned: new Map<string, StorageItem[]>(),
    tools: new Map<string, string>(),
    running: [] as string[],
    /** Services launchd has, by `domain/label`. */
    services: new Map<string, { path: string; program: string; pid?: number }>(),
    snapshots: [] as string[],
    /** Paths of login items. */
    login: [] as string[],
    /** What was run, without sudo and with it. */
    ran: [] as string[][],
    asRoot: [] as string[][],
    signals: [] as [number, string][],
    launched: [] as string[],
    /** Apps that ask about unsaved work. */
    stubborn: new Set<string>(),
    building: false,
    guarded: new Map<string, string>(),
    free: 100e9,
    now: NOW,
    lock: null as LockState | null,
    /** Whether sudo asks for no password. */
    open: false,
    /** What a program does instead of what is made up here. */
    answers: null as ((command: string[]) => Partial<Ran> | undefined) | null,
  };
  const quit = async (app: { pid: number; bundleId: string }, force: boolean): Promise<Stopped> => {
    if (!force && state.stubborn.has(app.bundleId)) return { state: "still running", waitedMs: 10 };
    state.processes.delete(app.pid);
    state.apps = state.apps.filter(({ pid }) => pid !== app.pid);
    return { state: "quit", waitedMs: 10 };
  };
  const helper: MacHelper = {
    apps: async () => state.apps,
    installed: async (id) => state.installed.find(({ bundleId }) => bundleId === id)?.path ?? null,
    quit: (app) => quit(app, false),
    forceQuit: (app) => quit(app, true),
    async launch(id) {
      state.launched.push(id);
      return { pid: 4242, startedUs: NOW * 1000 };
    },
    async trash(path) {
      let at = join(home, ".Trash", basename(path));
      while (existsSync(at)) at += " 2";
      renameSync(path, at);
      return at;
    },
    signer: async (path) => ({ signed: true, team: null, platform: false, apple: false, ...state.signers.get(path) }),
    screen: async () => ({ locked: false, idleSeconds: 3 }),
  };
  /** launchd and the rest, as far as anything here asks them. */
  function system(command: string[]): Ran {
    const ok = (stdout = ""): Ran => ({ exitCode: 0, stdout, stderr: "" });
    const no = (exitCode: number, stderr = ""): Ran => ({ exitCode, stdout: "", stderr });
    const [program, verb, target = "", file = ""] = command;
    const own = state.answers?.(command);
    if (own) return { ...ok(), ...own };
    if (program === "/bin/launchctl") {
      const found = state.services.get(target);
      if (verb === "print") return found ? ok(`${target} = {\n\tpath = ${found.path}\n\tprogram = ${found.program}\n${found.pid ? `\tpid = ${found.pid}\n` : ""}}\n`) : no(113);
      if (verb === "bootout") return state.services.delete(target) ? ok() : no(3, "No such process");
      if (verb === "bootstrap") state.services.set(`${target}/${basename(file, ".plist")}`, { path: file, program: "/x" });
      return ok();
    }
    if (program === "/usr/bin/tmutil") {
      if (verb === "deletelocalsnapshots") state.snapshots = state.snapshots.filter((name) => !name.includes(target));
      return ok(`Snapshots for disk /:\n${state.snapshots.join("\n")}\n`);
    }
    if (program === "/bin/kill") return state.processes.delete(Number(file)) ? ok() : no(1);
    if (program === "/bin/mkdir" || program === "/bin/mv") {
      const paths = command.slice(2);
      if (!paths.every((path) => path.startsWith(`${library}/`))) throw new Error(`Not in the pretend /Library: ${paths.join(" ")}`);
      const { exitCode, stderr } = Bun.spawnSync(command);
      return { exitCode, stdout: "", stderr: stderr.toString() };
    }
    return ok();
  }
  const cage = new Cage({ home, data, library, root: join(library, "Application Support/compAIny/cage") });
  const walker = new FolderWalker(false);
  const mac: Mac = {
    home, data, library, helper, walker, cage,
    uid: ME,
    // Files here can't belong to root, so whoever runs the tests plays root's part too.
    root: ME,
    async run(command) {
      state.ran.push(command);
      return system(command);
    },
    process: (pid) => state.processes.get(pid) ?? null,
    signal(pid, signal) {
      state.signals.push([pid, signal]);
      if (signal === "KILL" || !state.stubborn.has(String(pid))) state.processes.delete(pid);
    },
    running: () => state.running,
    footprint: () => 1e9,
    freeBytes: () => state.free,
    tool: (name) => state.tools.get(name) ?? null,
    apps: async () => state.installed,
    leftovers: () => state.leftovers,
    scanned: (category) => state.scanned.get(category) ?? null,
    login: {
      list: () => state.login.map((path) => ({ name: basename(path, ".app"), path })),
      add: (path) => state.login.push(path) > 0,
      remove(path) {
        state.login = state.login.filter((one) => one !== path);
        return true;
      },
    },
    guarded: (path) => state.guarded.get(path) ?? null,
    building: () => state.building,
    now: () => state.now,
    pollMs: 1,
  };
  const sudo: SudoRunner = async (args, password) => {
    const answer = (exitCode: number, stdout = "", stderr = "") => ({ exitCode, stdout: Buffer.from(stdout), stderr: Buffer.from(stderr), timedOut: false });
    if (args.join(" ") === "-k") return answer(0);
    if (args[0] === "-n") return state.open ? answer(0) : answer(1, "", "sudo: a password is required");
    if (args.slice(0, 5).join("|") !== "-k|-S|-p||--") throw new Error(`Not how sudo is asked: ${args.join(" ")}`);
    if (password!.line((bytes) => Buffer.from(bytes).toString()) !== `${PASSWORD}\n`) return answer(1, "", "Sorry, try again.\nsudo: no password was provided\nsudo: 1 incorrect password attempt");
    const command = args.slice(5);
    if (command[0] === "/usr/bin/true") return answer(0);
    state.asRoot.push(command);
    const { exitCode, stdout, stderr } = system(command);
    return answer(exitCode, stdout, stderr);
  };
  const locks = { load: () => state.lock, save: (lock: LockState) => void (state.lock = lock) };
  const hands = new Hands({ dryRun, locks }, { mac, sudo });
  return {
    home, library, data, state, mac, hands, sudo, locks,
    /** Writes a file, `~/` for the pretend home. Returns its path. */
    file(path: string, content = "x".repeat(5000)): string {
      const at = path.startsWith("~/") ? join(home, path.slice(2)) : path;
      mkdirSync(dirname(at), { recursive: true });
      writeFileSync(at, content);
      return at;
    },
    async unlock() {
      const unlocked = await hands.unlock(typed());
      if (!unlocked.ok) throw new Error(unlocked.said);
      return unlocked.session;
    },
    app(bundleId: string, pid: number, path = `/Applications/${bundleId}.app`) {
      const startedUs = NOW * 1000 + pid;
      state.apps.push({ pid, startedUs, bundleId, name: bundleId.split(".").at(-1)!, kind: "app", path, front: false, hidden: false, launchedAt: NOW });
      state.processes.set(pid, { pid, startedUs, uid: ME, zombie: false, name: bundleId, path: `${path}/Contents/MacOS/x` });
    },
    stop() {
      walker.stop();
      rmSync(top, { recursive: true, force: true });
    },
  };
}

export type PretendMac = ReturnType<typeof pretendMac>;

export const job = (label: string, program: string): string =>
  `<?xml version="1.0" encoding="UTF-8"?>\n<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array><string>${program}</string></array></dict></plist>\n`;
