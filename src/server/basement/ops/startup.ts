// Turning startup items of the owner off and on. For a LaunchAgent in ~/Library/LaunchAgents, off
// stops it and puts its file in the cage, and on brings it back. Login items are further down.
import { mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { Refusal, messageOf } from "../../errors.ts";
import type { ActionParams } from "../policy/index.ts";
import { cageItem, type Held, type Manifest } from "./cage.ts";
import { canonical, changed, exists, look, realFolder, sameThing, sha256, type Seen } from "./files.ts";
import { ms } from "./apps.ts";
import { loginLabel } from "./login.ts";
import { readPlist, textOf } from "./plist.ts";
import { renameExclusive } from "./system.ts";
import type { Kind, Mac, Outcome, Prepared, Target } from "./types.ts";
import { clean, DAY, done, failed, tilde } from "./words.ts";

const LAUNCHCTL = "/bin/launchctl";

export interface Service {
  loaded: boolean;
  program: string | null;
  /** The file launchd read it from. */
  path: string | null;
  pid: number | null;
}

/** What launchd knows about a service. Needs no admin rights, for root's services neither. */
export async function service(mac: Mac, target: string): Promise<Service> {
  const { exitCode, stdout } = await mac.run([LAUNCHCTL, "print", target], { timeoutMs: 10_000 });
  if (exitCode !== 0) return { loaded: false, program: null, path: null, pid: null };
  // Only what stands one step in: deeper ones belong to its parts.
  const value = (name: string) => new RegExp(`^\\t${name} = (.*)$`, "m").exec(stdout)?.[1] ?? null;
  return { loaded: true, program: value("program"), path: value("path"), pid: Number(value("pid")) || null };
}

export function readJob(path: string): { label: string; program: string } | null {
  const plist = readPlist(path, 1 << 20);
  if (!plist) return null;
  const args = plist.ProgramArguments;
  return { label: textOf(plist.Label), program: textOf(plist.Program) || (Array.isArray(args) ? textOf(args[0]) : "") };
}

/** The files in a folder that define this label. Usually one, named after it. */
export function filesFor(folder: string, wanted: string): string[] {
  let names: string[];
  try {
    names = readdirSync(folder).filter((name) => name.endsWith(".plist")).slice(0, 500);
  } catch {
    return [];
  }
  return names.map((name) => join(folder, name)).filter((path) => readJob(path)?.label === wanted);
}

interface StartupWas {
  label: string;
  plist: Seen;
  sha256: string | null;
  program: string;
  loaded: boolean;
}

const domain = (mac: Mac) => `gui/${mac.uid}`;
const agents = (mac: Mac) => join(realFolder(mac.home), "Library/LaunchAgents");
const notApple = (name: string) => {
  if (/^com\.apple\./i.test(name)) throw new Refusal("That is part of macOS. The basement leaves it alone.", 403);
};

function ownFile(mac: Mac, path: string): Seen {
  const seen = look(canonical(path) ?? path);
  if (!seen || seen.type !== "file") throw new Refusal("Its file in LaunchAgents isn't an ordinary file.");
  if (seen.uid !== mac.uid) throw new Refusal("Its file in LaunchAgents belongs to someone else.");
  return seen;
}

const targets = (mac: Mac, name: string, path: string, program: string, pid: number | null): Target[] => [
  { kind: "startup", name, label: name, domain: domain(mac), path, program: program || null, pid },
  { kind: "path", path },
];

const agentDisable: Kind<ActionParams["startup_disable"], StartupWas> = {
  admin: false,

  async prepare(mac, params) {
    notApple(params.label);
    const found = filesFor(agents(mac), params.label);
    if (found.length > 1) throw new Refusal(`${found.length} files in LaunchAgents have the label ${params.label}.`);
    if (found.length === 0) {
      const system = ["LaunchAgents", "LaunchDaemons"].some((folder) => filesFor(join(mac.library, folder), params.label).length > 0 || exists(join(mac.library, folder, `${params.label}.plist`)));
      throw new Refusal(system ? `${params.label} is in /Library, for the whole Mac. If its app is gone, it can be removed with the admin password.` : `No startup item of yours has the label ${params.label}.`, 404);
    }
    const plist = ownFile(mac, found[0]!);
    const state = await service(mac, `${domain(mac)}/${params.label}`);
    const program = state.program ?? readJob(plist.path)!.program;
    const info = state.pid === null ? null : mac.process(state.pid);
    return {
      text: `Turn off ${params.label} at login`,
      detail: `${tilde(plist.path, mac.home)}\nstarts ${tilde(program, mac.home)}\n${info ? `running, pid ${info.pid}` : state.loaded ? "loaded, not running" : "not loaded"}`,
      impact: "It stops now and doesn't start at login any more. Its file is kept in the cage.",
      undo: "It can be turned on again.",
      frees: info ? mac.footprint(info.pid) : null,
      targets: [
        ...targets(mac, params.label, plist.path, program, state.pid),
        ...(info ? [{ kind: "process" as const, name: clean(info.name, 40), pid: info.pid, startedAt: ms(info.startedUs), path: info.path, team: null }] : []),
      ],
      facts: { running: info !== null, ours: mac.cage.cameBack(plist.path) },
      was: { label: params.label, plist, sha256: sha256(plist.path), program, loaded: state.loaded },
    };
  },

  async check(mac, { was }) {
    const why = await changed(was.plist, mac.walker);
    if (why) return `${tilde(was.plist.path, mac.home)}: ${why}.`;
    const job = readJob(was.plist.path);
    if (sha256(was.plist.path) !== was.sha256 || job?.label !== was.label) return "What is in its file has changed.";
    const state = await service(mac, `${domain(mac)}/${was.label}`);
    if ((state.program ?? job.program) !== was.program) return "It starts another program now.";
    // The other way round is fine: that is where this goes anyway.
    return state.loaded && !was.loaded ? "It was loaded since." : null;
  },

  async run(mac, { was }, { beforeStep }) {
    const target = `${domain(mac)}/${was.label}`;
    beforeStep?.();
    if (was.loaded) {
      const { exitCode } = await mac.run([LAUNCHCTL, "bootout", target], { timeoutMs: 30_000 });
      if (exitCode !== 0 && (await service(mac, target)).loaded) return failed(`launchd didn't stop ${was.label} (it ended with ${exitCode}). Nothing was moved.`);
    }
    const halfway = (why: string): Outcome => failed(`${was.loaded ? "It was stopped, but its file is still there, so it starts again at login" : "Nothing was done"}: ${why}.`, { partial: was.loaded });
    try {
      beforeStep?.();
    } catch (error) {
      return { ...halfway(messageOf(error)), why: "stopped" };
    }
    if (canonical(was.plist.path) !== was.plist.path || !sameThing(was.plist, look(was.plist.path))) return halfway("the file changed right before the move");
    const now = mac.now();
    const id = mac.cage.newId(now);
    const to = mac.cage.placeFor(id, false, was.plist.path);
    const manifest: Manifest = {
      id,
      root: false,
      name: was.label,
      why: "Turned off at login",
      at: now,
      items: [cageItem(was.plist, to, { launchd: { domain: domain(mac), label: was.label, wasLoaded: was.loaded } })],
    };
    try {
      mac.cage.write(manifest);
      mkdirSync(dirname(to), { recursive: true, mode: 0o700 });
      if (!renameExclusive(was.plist.path, to)) throw new Error("macOS couldn't move it into the cage");
    } catch (error) {
      mac.cage.forget(manifest);
      return halfway(messageOf(error));
    }
    return done(`${was.label} is off and doesn't start at login any more. Its file is in the cage.`, {
      changed: { cageId: id, paths: [was.plist.path] },
      undo: { label: `Turn ${was.label} on again`, request: { action: "startup_enable", params: { label: was.label, quarantineId: id } }, until: null, admin: false },
    });
  },

  async settled(mac, { was }) {
    if (sameThing(was.plist, look(was.plist.path))) return "not done";
    return mac.cage.held({ root: false, label: was.label }).some(({ item }) => sameThing(was.plist, look(item.at))) ? "done" : "unknown";
  },
};

interface AgentWas extends StartupWas {
  /** Where it is in the cage. Null when it's only switched off in launchd. */
  caged: { id: string; index: number; at: string } | null;
}

const agentEnable: Kind<ActionParams["startup_enable"], AgentWas> = {
  admin: false,

  async prepare(mac, params) {
    notApple(params.label);
    const held = mac.cage.held({ root: false, id: params.quarantineId, label: params.label });
    if (held.length > 1) throw new Refusal(`${params.label} is in the cage ${held.length} times: say which one, with quarantineId (${held.map(({ manifest }) => manifest.id).join(", ")}).`);
    let was: EnableWas;
    if (held.length === 1) {
      const { manifest, item, index } = held[0]!;
      const seen = look(item.at);
      if (!seen || !sameThing(item, seen) || seen.type !== "file") throw new Refusal("What is in the cage isn't the file that was put there.");
      // The record is a file too, so where it says it came from is checked.
      if (canonical(item.from) !== item.from || dirname(item.from) !== agents(mac)) throw forbiddenPlace();
      if (exists(item.from)) throw new Refusal(`${tilde(item.from, mac.home)} is there already.`);
      const program = readJob(item.at)?.program ?? "";
      was = { label: params.label, plist: { ...seen, path: item.from }, sha256: sha256(item.at), program, loaded: false, caged: { id: manifest.id, index, at: item.at } };
    } else {
      if (params.quarantineId) throw new Refusal(`${params.label} isn't in the cage any more.`, 404);
      const found = filesFor(agents(mac), params.label);
      if (found.length !== 1) throw new Refusal(found.length > 1 ? `${found.length} files in LaunchAgents have the label ${params.label}.` : `No startup item that is off has the label ${params.label}.`, found.length > 1 ? 409 : 404);
      if ((await service(mac, `${domain(mac)}/${params.label}`)).loaded) throw new Refusal(`${params.label} is on already.`);
      const plist = ownFile(mac, found[0]!);
      was = { label: params.label, plist, sha256: sha256(plist.path), program: readJob(plist.path)!.program, loaded: false, caged: null };
    }
    const missing = was.program.startsWith("/") && !exists(was.program);
    if (missing) throw new Refusal(`${params.label} starts ${tilde(was.program, mac.home)}, which isn't there any more. It would only fail.`);
    return {
      text: `Turn on ${params.label} at login`,
      detail: `${tilde(was.plist.path, mac.home)}${was.caged ? " (from the cage)" : ""}\nstarts ${tilde(was.program, mac.home)}`,
      impact: "It starts now and at every login.",
      undo: "It can be turned off again.",
      frees: null,
      targets: targets(mac, params.label, was.plist.path, was.program, null),
      facts: { ours: was.caged !== null },
      was,
    };
  },

  async check(mac, { was }) {
    if (was.program.startsWith("/") && !exists(was.program)) return "The program it starts is gone.";
    if (was.caged) {
      if (exists(was.plist.path)) return "Something else is in its old place now.";
      if (!sameThing(was.plist, look(was.caged.at)) || sha256(was.caged.at) !== was.sha256) return "What is in the cage has changed.";
      return mac.cage.held({ root: false, id: was.caged.id, label: was.label }).length === 1 ? null : "It isn't in the cage any more.";
    }
    const why = await changed(was.plist, mac.walker);
    if (why) return `${tilde(was.plist.path, mac.home)}: ${why}.`;
    return (await service(mac, `${domain(mac)}/${was.label}`)).loaded ? "It is on already." : null;
  },

  async run(mac, { was }, { beforeStep }) {
    const target = `${domain(mac)}/${was.label}`;
    beforeStep?.();
    if (was.caged) {
      if (!renameExclusive(was.caged.at, was.plist.path)) return failed("macOS couldn't move its file back out of the cage.");
      try {
        mac.cage.restored(was.caged.id, [was.caged.index], mac.now());
      } catch (error) {
        renameExclusive(was.plist.path, was.caged.at);
        return failed(`The cage's record couldn't be changed, so it stays there: ${messageOf(error)}`);
      }
    } else {
      const { exitCode } = await mac.run([LAUNCHCTL, "enable", target], { timeoutMs: 30_000 });
      if (exitCode !== 0) return failed(`launchd didn't switch ${was.label} on (it ended with ${exitCode}).`);
    }
    const more = {
      changed: { paths: [was.plist.path] },
      undo: { label: `Turn ${was.label} off again`, request: { action: "startup_disable" as const, params: { label: was.label } }, until: mac.now() + 90 * DAY, admin: false },
    };
    try {
      beforeStep?.();
    } catch (error) {
      return failed(`Its file is back, so it starts at the next login, but not now: ${messageOf(error)}`, { ...more, partial: true, why: "stopped" });
    }
    const { exitCode } = await mac.run([LAUNCHCTL, "bootstrap", domain(mac), was.plist.path], { timeoutMs: 30_000 });
    if (exitCode === 0 || (await service(mac, target)).loaded) return done(`${was.label} is on, now and at every login.`, more);
    return failed(`Its file is back, but launchd didn't start it (it ended with ${exitCode}).`, { ...more, partial: true });
  },

  async settled(mac, { was }) {
    if (was.caged && !sameThing(was.plist, look(was.plist.path))) return sameThing(was.plist, look(was.caged.at)) ? "not done" : "unknown";
    return (await service(mac, `${domain(mac)}/${was.label}`)).loaded ? "done" : was.caged ? "unknown" : "not done";
  },
};

const forbiddenPlace = () => new Refusal("The cage's record says it came from somewhere else than LaunchAgents, so it isn't put back.", 403);

// ---- Login items ----------------------------------------------------------------------------------
// macOS keeps these in a list of its own, so there is no file to put away. What goes into the cage
// is a note of what was in the list, with which it's put back.

interface LoginWas {
  label: string;
  name: string;
  /** The app that is opened. */
  path: string;
  /** Its note in the cage, when it's off. */
  caged: { id: string; index: number; at: string } | null;
  login: true;
}
/** Where launchd has a domain, the cage's record has this. */
const LOGIN = "login";

const loginTargets = (was: LoginWas): Target[] => [
  { kind: "startup", name: was.name, label: was.label, domain: LOGIN, path: was.path, program: was.path, pid: null },
  { kind: "path", path: was.path },
];
const inList = (mac: Mac, label: string) => mac.login.list().find(({ path }) => loginLabel(path) === label);

const loginDisable: Kind<ActionParams["startup_disable"], LoginWas> = {
  admin: false,

  async prepare(mac, { label }) {
    const found = inList(mac, label);
    if (!found) throw new Refusal(`No login item has the label ${label}.`, 404);
    const was: LoginWas = { label, name: clean(found.name, 80), path: found.path, caged: null, login: true };
    return {
      text: `Don't open ${was.name} at login`,
      detail: tilde(found.path, mac.home),
      impact: "It isn't opened at login any more. If it runs now, it goes on running.",
      undo: "It can be turned on again.",
      frees: null,
      targets: loginTargets(was),
      facts: { ours: mac.cage.cameBack(found.path) },
      was,
    };
  },

  check: async (mac, { was }) => (inList(mac, was.label) ? null : "It isn't a login item any more."),

  async run(mac, { was }, { beforeStep }) {
    beforeStep?.();
    const now = mac.now();
    const id = mac.cage.newId(now);
    const at = join(mac.cage.placeFor(id, false, join(mac.home, "Login items")), `${was.label}.json`);
    mkdirSync(dirname(at), { recursive: true, mode: 0o700 });
    writeFileSync(at, JSON.stringify({ name: was.name, path: was.path }), { mode: 0o600 });
    const item = { ...cageItem(look(at)!, at, { launchd: { domain: LOGIN, label: was.label, wasLoaded: true } }), from: was.path };
    const manifest: Manifest = { id, root: false, name: was.name, why: "Turned off at login", at: now, items: [item] };
    mac.cage.write(manifest);
    if (!mac.login.remove(was.path) || inList(mac, was.label)) {
      rmSync(at, { force: true });
      mac.cage.forget(manifest);
      return failed(`macOS didn't take ${was.name} off its list. Turn it off in System Settings, under General, Login Items.`);
    }
    return done(`${was.name} isn't opened at login any more.`, {
      changed: { cageId: id },
      undo: { label: `Open ${was.name} at login again`, request: { action: "startup_enable", params: { label: was.label, quarantineId: id } }, until: null, admin: false },
    });
  },

  settled: async (mac, { was }) => (inList(mac, was.label) ? "not done" : "done"),
};

const loginEnable: Kind<ActionParams["startup_enable"], LoginWas> = {
  admin: false,

  async prepare(mac, { label, quarantineId }) {
    const [held] = mac.cage.held({ root: false, id: quarantineId, label });
    const { manifest, item, index } = held!;
    // The record is a file that other programs can write to, so its label has to be this path's own.
    if (loginLabel(item.from) !== label) throw new Refusal("The cage's record was changed, so it isn't put back.", 403);
    if (!exists(item.from)) throw new Refusal(`${tilde(item.from, mac.home)} isn't there any more. It would only fail.`);
    if (inList(mac, label)) throw new Refusal(`${clean(manifest.name, 80)} is on already.`);
    const was: LoginWas = { label, name: clean(manifest.name, 80), path: item.from, caged: { id: manifest.id, index, at: item.at }, login: true };
    return {
      text: `Open ${was.name} at login`,
      detail: tilde(was.path, mac.home),
      impact: "It is opened at every login. It isn't opened now.",
      undo: "It can be turned off again.",
      frees: null,
      targets: loginTargets(was),
      facts: { ours: true },
      was,
    };
  },

  async check(mac, { was }) {
    if (!exists(was.path)) return "The app is gone.";
    if (inList(mac, was.label)) return "It is on already.";
    return mac.cage.held({ root: false, id: was.caged!.id, label: was.label }).length === 1 ? null : "It isn't in the cage any more.";
  },

  async run(mac, { was }, { beforeStep }) {
    beforeStep?.();
    if (!mac.login.add(was.path) || !inList(mac, was.label)) return failed(`macOS didn't put ${was.name} on its list. Turn it on in System Settings, under General, Login Items.`);
    mac.cage.restored(was.caged!.id, [was.caged!.index], mac.now());
    rmSync(was.caged!.at, { force: true });
    return done(`${was.name} is opened at every login again.`, {
      undo: { label: `Don't open ${was.name} at login`, request: { action: "startup_disable", params: { label: was.label, scope: "login_item" } }, until: null, admin: false },
    });
  },

  settled: async (mac, { was }) => (inList(mac, was.label) ? "done" : "not done"),
};

// ---- Either kind -----------------------------------------------------------------------------------

export type EnableWas = AgentWas | LoginWas;
const isLogin = <A>(prepared: Prepared<A | LoginWas>): prepared is Prepared<LoginWas> => "login" in (prepared.was as object);
const either = <P, A>(agent: Kind<P, A>, login: Kind<P, LoginWas>, wantsLogin: (mac: Mac, params: P) => boolean): Kind<P, A | LoginWas> => ({
  admin: false,
  prepare: (mac, params) => (wantsLogin(mac, params) ? login : agent).prepare(mac, params),
  check: (mac, prepared) => (isLogin(prepared) ? login.check(mac, prepared) : agent.check(mac, prepared as Prepared<A>)),
  run: (mac, prepared, options) => (isLogin(prepared) ? login.run(mac, prepared, options) : agent.run(mac, prepared as Prepared<A>, options)),
  settled: (mac, prepared) => (isLogin(prepared) ? login.settled(mac, prepared) : agent.settled(mac, prepared as Prepared<A>)),
});

export const startupDisable = either(agentDisable, loginDisable, (_, { scope }) => scope === "login_item");
export const startupEnable = either(agentEnable, loginEnable, (mac, { label, quarantineId }) => mac.cage.held({ root: false, id: quarantineId, label }).some(({ item }) => item.launchd!.domain === LOGIN));

/** What the basement turned off, which macOS itself doesn't list any more. */
export const turnedOff = (held: Held[]): { label: string; name: string; login: boolean; program: string | null }[] =>
  held.flatMap(({ manifest, item }) => {
    if (!item.launchd) return [];
    const login = item.launchd.domain === LOGIN;
    return [{ label: item.launchd.label, name: manifest.name, login, program: login ? item.from : readJob(item.at)?.program || null }];
  });
