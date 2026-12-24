// Quitting and opening apps, and stopping single processes.
import { z } from "zod";
import { Refusal, messageOf } from "../../errors.ts";
import type { AppInstance } from "../helper/index.ts";
import type { ProcessInfo } from "./system.ts";
import type { Facts, Kind, Mac, Outcome, Prepared, Target, Undo } from "./types.ts";
import { clean, clock, count, DAY, done, failed, tilde } from "./words.ts";

const bundleId = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/, "That isn't an app's id, such as com.spotify.client.");
const FORCE_MS = 5_000;

export const ms = (us: number): number => Math.floor(us / 1000);
export const same = (a: Pick<ProcessInfo, "startedUs">, startedAt: number): boolean => ms(a.startedUs) === Math.floor(startedAt);
export const alive = (mac: Mac, was: { pid: number; startedUs: number }): boolean => {
  const now = mac.process(was.pid);
  return now !== null && !now.zombie && now.startedUs === was.startedUs;
};

/** What macOS keeps its own programs in. Compared without case, like every refusal. */
const SYSTEM = ["/system/", "/usr/libexec/", "/usr/sbin/", "/usr/bin/", "/bin/", "/sbin/", "/library/apple/"];
export const isSystemPath = (path: string): boolean => SYSTEM.some((folder) => path.toLowerCase().startsWith(folder));

interface AppWas {
  name: string;
  instances: (AppInstance & { path: string })[];
}

async function instances(mac: Mac, id: string): Promise<AppWas> {
  const apps = (await mac.helper.apps()).filter((app) => app.bundleId === id);
  return {
    name: clean(apps[0]?.name || id, 80),
    instances: apps.flatMap(({ pid, startedUs }) => {
      const info = mac.process(pid);
      return info && !info.zombie && info.startedUs === startedUs ? [{ pid, startedUs, bundleId: id, path: info.path }] : [];
    }),
  };
}

const target = (instance: AppInstance & { path: string }, team: string | null): Target => ({
  kind: "app",
  bundleId: instance.bundleId,
  path: instance.path || null,
  team,
  pid: instance.pid,
  startedAt: ms(instance.startedUs),
});

export const openAgain = (mac: Mac, name: string, id: string): Undo => ({
  label: `Open ${name} again`,
  request: { action: "app_launch", params: { bundleId: id, background: true } },
  until: mac.now() + DAY,
  admin: false,
});

function quitting(force: boolean): Kind<{ bundleId: string; timeoutS: number }, AppWas> {
  return {
    admin: false,
    params: z.strictObject({ bundleId, timeoutS: z.number().int().min(1).max(30).default(10) }),

    async prepare(mac, params) {
      const was = await instances(mac, params.bundleId);
      if (was.instances.length === 0) throw new Refusal(`${params.bundleId} isn't running.`, 404);
      const { team } = await mac.helper.signer(was.instances[0]!.path);
      const memory = was.instances.map(({ pid }) => mac.footprint(pid) ?? 0).reduce((a, b) => a + b, 0);
      return {
        text: `${force ? "Force quit" : "Quit"} ${was.name}`,
        detail: `${params.bundleId} · ${was.instances.map(({ pid, startedUs }) => `pid ${pid}, started ${clock(ms(startedUs))}`).join("; ")}`,
        impact: force ? "Whatever isn't saved in it is lost." : "It quits as if you chose Quit. If it asks about unsaved work, it stays open and the question is yours.",
        undo: force ? "It can be opened again, but what wasn't saved is lost." : "It can be opened again.",
        frees: memory || null,
        targets: was.instances.map((instance) => target(instance, team)),
        facts: { running: true },
        was,
      };
    },

    async check(mac, { was, params }) {
      const left = was.instances.filter((instance) => alive(mac, instance));
      // One that quit by itself is fine: then there is less to do.
      if (left.length === 0) return null;
      const now = await instances(mac, params.bundleId as string);
      const lost = left.find((instance) => now.instances.find(({ pid }) => pid === instance.pid)?.path !== instance.path);
      return lost ? `Process ${lost.pid} isn't ${was.name} any more.` : null;
    },

    async run(mac, { was, params }) {
      const timeoutMs = force ? FORCE_MS : (params.timeoutS as number) * 1000;
      const results = await Promise.all(
        was.instances.map(async (instance) => {
          if (!alive(mac, instance)) return { instance, state: "gone" as const };
          const { state } = force ? await mac.helper.forceQuit(instance, timeoutMs) : await mac.helper.quit(instance, timeoutMs);
          return { instance, state };
        }),
      );
      const pids = (...states: string[]) => results.filter(({ state }) => states.includes(state)).map(({ instance }) => instance.pid);
      const [quit, stayed] = [pids("quit"), pids("still running", "refused")];
      const undo = quit.length > 0 && !force ? openAgain(mac, was.name, params.bundleId as string) : null;
      if (stayed.length > 0) {
        const why = force ? `${was.name} is still running, even after a force quit.` : `${was.name} is still open. It may be asking whether to save something, so nothing was forced.`;
        return failed(quit.length > 0 ? `${why} ${count(quit.length, "copy", "copies")} of it did quit.` : why, { partial: quit.length > 0, changed: { pids: quit }, undo });
      }
      if (quit.length === 0) return done(`${was.name} had already quit.`);
      return done(force ? `${was.name} was forced to quit. What wasn't saved in it is lost.` : `${was.name} quit.`, { changed: { pids: quit }, undo });
    },

    settled: async (mac, { was }) => (was.instances.some((instance) => alive(mac, instance)) ? "not done" : "done"),
  };
}

export const appQuit = quitting(false);
export const appForceQuit = quitting(true);

export const appLaunch: Kind<{ bundleId: string; background: boolean }, AppWas & { path: string | null }> = {
  admin: false,
  params: z.strictObject({ bundleId, background: z.boolean().default(false) }),

  async prepare(mac, params) {
    const running = await instances(mac, params.bundleId);
    const path = await mac.helper.installed(params.bundleId);
    if (!path && running.instances.length === 0) throw new Refusal(`No app with the id ${params.bundleId} is installed.`, 404);
    const name = running.instances.length > 0 ? running.name : clean(path!.split("/").at(-1)!.replace(/\.app$/i, ""), 80);
    const { team } = path ? await mac.helper.signer(path) : { team: null };
    return {
      text: `Open ${name}${params.background ? " in the background" : ""}`,
      detail: `${params.bundleId}${path ? ` · ${tilde(path, mac.home)}` : ""}${running.instances.length > 0 ? " · already open" : ""}`,
      impact: "It opens as if you clicked it.",
      undo: "It can be quit again.",
      frees: null,
      targets: [{ kind: "app", bundleId: params.bundleId, path, team, pid: null, startedAt: null }],
      facts: { running: running.instances.length > 0 },
      was: { ...running, name, path },
    };
  },

  async check(mac, { was, params }) {
    if ((await instances(mac, params.bundleId as string)).instances.length > 0) return null;
    return (await mac.helper.installed(params.bundleId as string)) === was.path ? null : `${was.name} isn't where it was.`;
  },

  async run(mac, { was, params }) {
    const id = params.bundleId as string;
    if ((await instances(mac, id)).instances.length > 0) return done(`${was.name} was already open.`);
    const { pid } = await mac.helper.launch(id, params.background as boolean);
    return done(`${was.name} is open.`, {
      changed: { pids: [pid] },
      undo: { label: `Quit ${was.name}`, request: { action: "app_quit", params: { bundleId: id } }, until: mac.now() + DAY, admin: false },
    });
  },

  settled: async (mac, { params }) => ((await instances(mac, params.bundleId as string)).instances.length > 0 ? "done" : "not done"),
};

// ---- One process ------------------------------------------------------------------------------

export const signalParams = z.strictObject({
  pid: z.number().int().min(2).max(999_999),
  /** Milliseconds since 1970, as the room shows it. A pid alone could be another process by now. */
  startedAt: z.number().positive(),
  signal: z.enum(["TERM", "KILL"]).default("TERM"),
});
export type SignalParams = z.infer<typeof signalParams>;

/** What both kinds of signal need to know about a process. */
export async function lookAtProcess(mac: Mac, params: SignalParams): Promise<{ info: ProcessInfo; targets: Target[]; facts: Facts; detail: string }> {
  const info = mac.process(params.pid);
  if (!info || info.zombie) throw new Refusal(`No process has the number ${params.pid}.`, 404);
  if (!same(info, params.startedAt)) throw new Refusal(`Process ${params.pid} is another one than you mean: this one started at ${clock(ms(info.startedUs))}.`);
  const signer = info.path ? await mac.helper.signer(info.path) : null;
  const root = info.uid === mac.root;
  return {
    info,
    targets: [{ kind: "process", pid: info.pid, startedAt: ms(info.startedUs), path: info.path, team: signer?.team ?? null }],
    // One of root's that doesn't even say what it is counts as macOS's.
    facts: { running: true, root, platform: isSystemPath(info.path) || signer?.platform === true || (root && (!info.path || signer?.apple === true)) },
    detail: `${tilde(info.path || info.name, mac.home)} · pid ${info.pid}, started ${clock(ms(info.startedUs))}`,
  };
}

/** Why it isn't the process that was recorded any more, or null. */
export function processChanged(mac: Mac, was: ProcessInfo): string | null {
  const now = mac.process(was.pid);
  if (!now || now.zombie) return `Process ${was.pid} has ended.`;
  if (now.startedUs !== was.startedUs) return `Process ${was.pid} is another one now.`;
  if (now.uid !== was.uid) return `Process ${was.pid} belongs to someone else now.`;
  if (now.path !== was.path) return `Process ${was.pid} runs another program now.`;
  return null;
}

export const signalImpact = (signal: string): string =>
  signal === "KILL" ? "It ends at once. What it hasn't saved is lost." : "It is asked to end. What it hasn't saved may be lost.";

export async function gone(mac: Mac, was: { pid: number; startedUs: number }, withinMs: number): Promise<boolean> {
  for (const until = Date.now() + withinMs; alive(mac, was); await Bun.sleep(mac.pollMs)) if (Date.now() >= until) return false;
  return true;
}

export function signalOutcome(was: ProcessInfo, signal: string, ended: boolean): Outcome {
  const name = clean(was.name, 40);
  if (ended) return done(`${name} ended.`, { changed: { pids: [was.pid] } });
  return failed(`${name} got the signal but is still running${signal === "TERM" ? ". Some programs ignore this one; KILL can't be ignored" : ""}.`);
}

export const processSignal: Kind<SignalParams, ProcessInfo> = {
  admin: false,
  params: signalParams,

  async prepare(mac, params) {
    const { info, targets, facts, detail } = await lookAtProcess(mac, params);
    if (info.uid !== mac.uid) throw new Refusal(info.uid === mac.root ? "That process belongs to root, so it needs kill_root_process and the admin password." : "That process belongs to another user.");
    const name = clean(info.name, 40);
    return {
      text: params.signal === "KILL" ? `Kill ${name}` : `Stop ${name}`,
      detail: `${detail} · ${params.signal}`,
      impact: signalImpact(params.signal),
      undo: "It can't be undone.",
      frees: mac.footprint(info.pid),
      targets,
      facts,
      was: info,
    };
  },

  check: async (mac, { was }) => processChanged(mac, was),

  async run(mac, { was, params }: Prepared<ProcessInfo>) {
    const signal = params.signal as "TERM" | "KILL";
    try {
      mac.signal(was.pid, signal);
    } catch (error) {
      if ((error as { code?: string }).code !== "ESRCH") return failed(`macOS didn't pass the signal on: ${messageOf(error)}`);
    }
    return signalOutcome(was, signal, await gone(mac, was, signal === "KILL" ? 2_000 : 5_000));
  },

  settled: async (mac, { was }) => (alive(mac, was) ? "not done" : "done"),
};
