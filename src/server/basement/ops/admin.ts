// What needs the admin password. Each action works out its commands when it's proposed, so the
// owner sees exactly them; before they run they are worked out again and have to be the same.
import { dirname, join } from "node:path";
import { Refusal, messageOf } from "../../errors.ts";
import type { ActionParams } from "../policy/index.ts";
import { ownerOf, vendorOf, isNamedAfter } from "../storage/apps.ts";
import { gone, lookAtProcess, processChanged, signalImpact, signalOutcome } from "./apps.ts";
import { cageItem, type CageItem, type Manifest } from "./cage.ts";
import * as commands from "./commands.ts";
import { canonical, changed, exists, isFolder, look, measured, sameThing, sha256, withinFold, type Seen } from "./files.ts";
import { readJob, service, startupEnable, type EnableWas } from "./startup.ts";
import { SudoRefused } from "./sudo.ts";
import type { ProcessInfo } from "./system.ts";
import type { Kind, Mac, Outcome, Prepared, RunOptions, Undo } from "./types.ts";
import { clean, count, done, failed, size } from "./words.ts";

export const adminPaths = (mac: Mac): commands.AdminPaths => ({ library: mac.library, cage: mac.cage.rootFolder });
const forbidden = (message: string) => new Refusal(message, 403);
const STEP_MS = 30_000;
const TIMES: Record<string, number> = { "/usr/bin/tmutil": 180_000, "/usr/bin/sfltool": 60_000 };

type Steps = { ran: NonNullable<Outcome["commands"]>; output: string } & ({ failure: null } | { failure: Outcome });

/** Runs the commands one after the other and stops at the first that fails, unless `forgive` lets it pass. */
async function steps(mac: Mac, prepared: Prepared, again: string[][], { sudo, beforeStep }: RunOptions, forgive?: (index: number) => Promise<boolean>): Promise<Steps> {
  const ran: Steps["ran"] = [];
  const stop = (said: string, why: Outcome["why"]): Steps => ({ ran, output: "", failure: failed(said, { why, partial: ran.some(({ exitCode }) => exitCode === 0), commands: ran }) });
  if (!sudo) return stop("This needs the admin password.", "password");
  if (JSON.stringify(again) !== JSON.stringify(prepared.commands)) return stop("The commands aren't the ones that were approved, so nothing was run.", "stale");
  let output = "";
  for (const [index, command] of again.entries()) {
    try {
      beforeStep?.();
    } catch (error) {
      return stop(messageOf(error), "stopped");
    }
    try {
      const answer = await sudo.run(command, TIMES[command[0]!] ?? STEP_MS);
      ran.push({ command, exitCode: answer.exitCode });
      output = answer.stdout;
      if (answer.exitCode !== 0 && !(await forgive?.(index))) {
        return stop(`${command.slice(0, 2).join(" ")} ended with ${answer.exitCode}${answer.stderr.trim() ? `: ${clean(answer.stderr.trim(), 200)}` : ""}.`, "failed");
      }
    } catch (error) {
      ran.push({ command, exitCode: -1 });
      return stop(messageOf(error), error instanceof SudoRefused ? error.why : "failed");
    }
  }
  return { ran, output, failure: null };
}

const adminUndo = (label: string, cageId: string): Undo => ({ label, request: { action: "quarantine_restore", params: { quarantineId: cageId } }, until: null, admin: true });

/** Whether everything left its place and is in the cage. Looks without admin rights. */
const notMoved = (items: CageItem[]): string[] =>
  items.flatMap((item) => (exists(item.from) ? [`${clean(item.from)} is still there`] : sameThing(item, look(item.at)) ? [] : [`${clean(item.from)} isn't in the cage`]));

/** Moves things into root's cage, and checks what really happened. */
async function stow(mac: Mac, prepared: Prepared<{ manifest: Manifest }>, again: string[][], options: RunOptions, forgive?: (index: number) => Promise<boolean>): Promise<Outcome> {
  const { manifest } = prepared.was;
  if (!options.sudo) return failed("This needs the admin password.", { why: "password" });
  mac.cage.write(manifest);
  const { failure, ran } = await steps(mac, prepared, again, options, forgive);
  const caged = mac.cage.held({ root: true, id: manifest.id });
  const wrong = notMoved(manifest.items);
  // Whatever did get there can be put back, even when the rest failed.
  const undo = caged.length > 0 ? adminUndo(`Put ${manifest.name} back`, manifest.id) : null;
  if (caged.length === 0) mac.cage.forget(manifest);
  const changed = caged.length > 0 ? { cageId: manifest.id, paths: caged.map(({ item }) => item.from) } : {};
  if (failure) return { ...failure, undo, changed, partial: failure.partial || caged.length > 0 };
  if (wrong.length > 0) return failed(`Not everything went into the cage: ${wrong.join(", ")}.`, { partial: caged.length > 0, undo, changed, commands: ran });
  return done("", { undo, changed, commands: ran });
}

/** Not known until somebody looks: the password is gone, so nothing goes on by itself after a crash. */
async function stowSettled(prepared: Prepared<{ manifest: Manifest }>): Promise<"done" | "not done" | "unknown"> {
  const { items } = prepared.was.manifest;
  if (notMoved(items).length === 0) return "done";
  return items.every((item) => sameThing(item, look(item.from))) ? "not done" : "unknown";
}

// ---- A service whose app is gone ----------------------------------------------------------------

interface DaemonWas {
  label: string;
  plist: Seen;
  program: Seen;
  loaded: boolean;
  team: string | null;
  manifest: Manifest;
}

function rootFile(mac: Mac, path: string, what: string): Seen {
  const seen = canonical(path) === path ? look(path) : null;
  if (!seen) throw new Refusal(exists(path) ? `${what} isn't at its real path.` : `${what} isn't there.`, exists(path) ? 409 : 404);
  if (seen.type !== "file") throw new Refusal(`${what} isn't an ordinary file.`);
  if (seen.uid !== mac.root) throw new Refusal(`${what} doesn't belong to root.`);
  return seen;
}

/**
 * What launchd knows, once it is certain that this file is this service's. Otherwise one service
 * would be stopped and another's files moved. Root can keep a file unreadable: then launchd has to
 * say that it read it.
 */
async function identify(mac: Mac, label: string, plist: string): Promise<{ loaded: boolean; pid: number | null; program: string } | string> {
  const state = await service(mac, `system/${label}`);
  const job = readJob(plist);
  if (job && job.label !== label) return `The file's own label isn't ${label}, so it is another service's.`;
  if (!job && !state.loaded) return "Its file can't be read and it isn't loaded, so nothing proves that it is this service's.";
  if (state.loaded && state.path !== plist) return `launchd didn't load ${label} from ${plist}.`;
  return { loaded: state.loaded, pid: state.pid, program: state.program ?? job?.program ?? "" };
}

async function orphaned(mac: Mac, team: string | null, label: string): Promise<string | null> {
  const owner = ownerOf(await mac.apps(), team, vendorOf(label));
  return owner ? `${clean(owner.name, 80)} is installed, and this belongs to it.` : null;
}

const daemonCommands = ({ label, manifest }: Pick<DaemonWas, "label" | "manifest">): string[][] => [
  commands.stopService(label),
  commands.makeFolders(...manifest.items.map((item) => dirname(item.at))),
  ...manifest.items.map((item) => commands.move(item.from, item.at)),
];

export const daemonRemove: Kind<ActionParams["daemon_remove"], DaemonWas> = {
  admin: true,

  async prepare(mac, { label }) {
    if (!commands.isServiceLabel(label)) throw forbidden("That isn't the label of a service that may be removed.");
    const plist = rootFile(mac, join(mac.library, "LaunchDaemons", `${label}.plist`), "Its file in LaunchDaemons");
    const state = await identify(mac, label, plist.path);
    if (typeof state === "string") throw new Refusal(state);
    if (dirname(state.program) !== join(mac.library, "PrivilegedHelperTools")) throw new Refusal("Its program isn't in /Library/PrivilegedHelperTools, so it isn't an app's helper.");
    const program = rootFile(mac, state.program, "Its program");
    const signer = await mac.helper.signer(program.path);
    const why = await orphaned(mac, signer.team, label);
    if (why) throw new Refusal(why);
    const now = mac.now();
    const id = mac.cage.newId(now);
    const place = (from: string) => mac.cage.placeFor(id, true, from);
    const manifest: Manifest = {
      id,
      root: true,
      name: label,
      why: "A service whose app isn't installed",
      at: now,
      items: [
        cageItem(plist, place(plist.path), { launchd: { domain: "system", label, wasLoaded: state.loaded } }),
        cageItem(program, place(program.path), { team: signer.team }),
      ],
    };
    const was: DaemonWas = { label, plist, program, loaded: state.loaded, team: signer.team, manifest };
    return {
      text: `Remove the service ${label}`,
      detail: `${plist.path}\n${program.path}\n${state.pid ? `running as root, pid ${state.pid}` : state.loaded ? "loaded" : "not loaded"} · no installed app has ${signer.team ? `its team (${signer.team}) or ` : ""}the name ${vendorOf(label) ?? label}`,
      impact: "It stops, and its two files go into root's cage.",
      undo: "It can be put back, with the admin password again.",
      frees: plist.bytes + program.bytes,
      targets: [
        { kind: "startup", name: label, label, domain: "system", path: plist.path, program: program.path, pid: state.pid },
        { kind: "path", path: plist.path },
        { kind: "path", path: program.path },
      ],
      facts: { running: state.pid !== null, root: true, orphan: true, platform: signer.platform || signer.apple },
      commands: daemonCommands(was),
      was,
    };
  },

  async check(mac, { was }) {
    for (const file of [was.plist, was.program]) {
      const why = await changed(file, mac.walker);
      if (why) return `${file.path}: ${why}.`;
    }
    const state = await identify(mac, was.label, was.plist.path);
    if (typeof state === "string") return state;
    if (state.loaded !== was.loaded) return state.loaded ? "It was loaded since." : "It was stopped since.";
    if (state.program && state.program !== was.program.path) return "It starts another program now.";
    return orphaned(mac, was.team, was.label);
  },

  async run(mac, prepared, options) {
    const { was } = prepared;
    const loaded = async () => (await service(mac, `system/${was.label}`)).loaded;
    // Stopping one that isn't running fails, and is what was wanted.
    const outcome = await stow(mac, prepared, daemonCommands(was), options, async (index) => index === 0 && !(await loaded()));
    if (!outcome.ok) return outcome;
    if (await loaded()) return failed(`Its files are in the cage, but ${was.label} is still loaded.`, { ...outcome, ok: false, said: `Its files are in the cage, but ${was.label} is still loaded.`, partial: true, why: "failed" });
    return { ...outcome, said: `${was.label} is stopped, and its files are in root's cage.` };
  },

  settled: (_mac, prepared) => stowSettled(prepared),
};

// ---- What an uninstalled app left in /Library -----------------------------------------------------

interface LeftoversWas {
  paths: Seen[];
  /** Whose they were. */
  owners: string[];
  manifest: Manifest;
}

const leftoverCommands = (manifest: Manifest): string[][] =>
  manifest.items.flatMap((item) => [commands.makeFolders(dirname(item.at)), commands.move(item.from, item.at)]);

async function ownerBack(mac: Mac, owners: string[]): Promise<string | null> {
  const apps = await mac.apps();
  for (const owner of owners) {
    const app = ownerOf(apps, null, vendorOf(owner)) ?? ownerOf(apps, null, owner.toLowerCase());
    if (app) return `${clean(app.name, 80)} is installed, and this belongs to it.`;
  }
  return null;
}

export const leftoversQuarantine: Kind<ActionParams["leftovers_quarantine"], LeftoversWas> = {
  admin: true,

  async prepare(mac, params) {
    const found: Seen[] = [];
    const owners = new Map<string, string>();
    for (const path of params.paths) {
      if (!commands.isMovable(path, adminPaths(mac))) throw forbidden(`${clean(path)} isn't in one of the folders of /Library where apps leave things.`);
      const real = canonical(path);
      if (!real || !exists(path)) throw new Refusal(`${clean(path)} isn't there.`, 404);
      if (real !== path) throw new Refusal(`${clean(path)} isn't its real path. That is ${clean(real)}.`);
      if (found.some((other) => withinFold(path, other.path) || withinFold(other.path, path))) throw new Refusal(`${clean(path)} is in there twice.`);
      const leftover = mac.leftovers().find((one) => one.paths.includes(path));
      if (!leftover) throw new Refusal(`${clean(path)} isn't known as something an uninstalled app left behind.`);
      if (!isNamedAfter(path, leftover.owner, leftover.name)) throw new Refusal(`${clean(path)} doesn't have the name of ${clean(leftover.name, 80)}.`);
      owners.set(leftover.owner, leftover.name);
      found.push(await measured(look(path)!, mac.walker, 10_000));
    }
    const why = await ownerBack(mac, [...owners.keys()]);
    if (why) throw new Refusal(why);
    const now = mac.now();
    const id = mac.cage.newId(now);
    const name = clean([...owners.values()].join(", "), 120);
    const manifest: Manifest = { id, root: true, name: `Leftovers of ${name}`, why: "Left behind by an app that isn't installed", at: now, items: found.map((seen) => cageItem(seen, mac.cage.placeFor(id, true, seen.path))) };
    const bytes = found.reduce((sum, item) => sum + item.bytes, 0);
    return {
      text: `Put away what ${name} left in /Library`,
      detail: `${found.map(({ path }) => clean(path)).join("\n")}\n${size(bytes)}`,
      impact: "It goes into root's cage. The space isn't free until the cage is emptied by hand.",
      undo: "It can be put back, with the admin password again.",
      frees: null,
      targets: found.map(({ path }) => ({ kind: "path", path })),
      facts: { orphan: true, root: found.every(({ uid }) => uid === mac.root), bytes },
      commands: leftoverCommands(manifest),
      was: { paths: found, owners: [...owners.keys()], manifest },
    };
  },

  async check(mac, { was }) {
    for (const seen of was.paths) {
      const why = await changed(seen, mac.walker);
      if (why) return `${clean(seen.path)}: ${why}.`;
    }
    return ownerBack(mac, was.owners);
  },

  async run(mac, prepared, options) {
    const outcome = await stow(mac, prepared, leftoverCommands(prepared.was.manifest), options);
    return outcome.ok ? { ...outcome, said: `${count(prepared.was.paths.length, "thing")} went into root's cage.` } : outcome;
  },

  settled: (_mac, prepared) => stowSettled(prepared),
};

// ---- Back from the cage ---------------------------------------------------------------------------

interface RestoreWas {
  id: string;
  items: { index: number; item: CageItem }[];
}

/** Why it may not go back, or null. The record is a file the owner's programs can write to, so root believes nothing in it. */
function mayReturn(mac: Mac, item: CageItem): string | null {
  const paths = adminPaths(mac);
  if (!commands.isCagePath(item.at, paths) || canonical(item.at) !== item.at) return "Its place in the cage isn't in root's cage.";
  if (!commands.isMovable(item.from, paths)) return `${clean(item.from)} isn't a place that admin actions take things from.`;
  const now = look(item.at);
  if (!now) return "It isn't in the cage any more.";
  if (!sameThing(item, now)) return "What is in the cage isn't what was put there.";
  if (now.type === "link") return "What is in the cage is a link.";
  if (now.uid !== mac.root && (commands.isLaunchdPath(item.from, mac.library) || now.uid !== item.uid)) return "What is in the cage doesn't belong to root.";
  if (exists(item.from)) return `Something else is at ${clean(item.from)} now.`;
  if (!isFolder(dirname(item.from)) || canonical(item.from) !== item.from) return "The folder it was in is gone.";
  if (item.sha256 !== null && now.type === "file") {
    const hash = sha256(item.at);
    if (hash !== null && hash !== item.sha256) return "What is in the cage has changed.";
  }
  return null;
}

const restoreCommands = (mac: Mac, items: RestoreWas["items"]): string[][] => [
  ...items.map(({ item }) => commands.move(item.at, item.from)),
  ...items.filter(({ item }) => item.launchd?.domain === "system" && commands.isDaemonPlist(item.from, mac.library)).map(({ item }) => commands.startService(item.from)),
];

const rootRestore: Kind<ActionParams["quarantine_restore"], RestoreWas> = {
  admin: true,

  async prepare(mac, { quarantineId: cageId, item: only }) {
    const held = mac.cage.held({ root: true, id: cageId }).filter(({ index }) => only === undefined || index === only);
    if (held.length === 0) throw new Refusal("That isn't in root's cage any more.", 404);
    for (const { item } of held) {
      const why = mayReturn(mac, item);
      if (why) throw new Refusal(why);
    }
    const items = held.map(({ item, index }) => ({ item, index }));
    const label = items.find(({ item }) => item.launchd)?.item.launchd?.label;
    return {
      text: `Put ${held[0]!.manifest.name} back from the cage`,
      detail: items.map(({ item }) => clean(item.from)).join("\n"),
      impact: label ? "Its files go back, and the service starts again as root." : "It goes back to where it was.",
      undo: label ? "The service can be removed again." : "It can be put into the cage again.",
      frees: null,
      targets: items.flatMap(({ item }) => [
        { kind: "path" as const, path: item.from },
        ...(item.launchd ? [{ kind: "startup" as const, name: item.launchd.label, label: item.launchd.label, domain: item.launchd.domain, path: item.from, program: null, pid: null }] : []),
      ]),
      facts: { root: true, ours: true },
      commands: restoreCommands(mac, items),
      was: { id: cageId, items },
    };
  },

  async check(mac, { was }) {
    const held = mac.cage.held({ root: true, id: was.id });
    for (const { item, index } of was.items) {
      const now = held.find((one) => one.index === index);
      if (!now) return "It isn't in the cage any more.";
      if (now.item.from !== item.from || now.item.at !== item.at) return "The cage's record has changed.";
      const why = mayReturn(mac, now.item);
      if (why) return why;
    }
    return null;
  },

  async run(mac, prepared, options) {
    const { was } = prepared;
    const { failure, ran } = await steps(mac, prepared, restoreCommands(mac, was.items), options);
    const back = was.items.filter(({ item }) => sameThing(item, look(item.from)));
    let record = "";
    try {
      if (back.length > 0) mac.cage.restored(was.id, back.map(({ index }) => index), mac.now());
    } catch (error) {
      record = ` The cage's record couldn't be changed: ${messageOf(error)}`;
    }
    const changed = { paths: back.map(({ item }) => item.from), cageId: was.id };
    if (failure) return { ...failure, said: `${failure.said}${back.length > 0 ? ` ${back.length} of ${was.items.length} went back.` : ""}${record}`, changed, partial: back.length > 0 };
    if (back.length < was.items.length || record) return failed(`${back.length} of ${was.items.length} went back.${record}`, { changed, partial: back.length > 0, commands: ran });
    return done(`${count(back.length, "thing")} went back from the cage.`, { changed, commands: ran });
  },

  async settled(_mac, { was }) {
    const back = was.items.filter(({ item }) => sameThing(item, look(item.from))).length;
    return back === 0 ? "not done" : "unknown";
  },
};

/** Out of either cage. The owner's holds only what was turned off at login, so there it means turning it on again. */
export const quarantineRestore: Kind<ActionParams["quarantine_restore"], RestoreWas | EnableWas> = {
  admin: true,

  async prepare(mac, params) {
    const [own] = mac.cage.held({ root: false, id: params.quarantineId });
    if (!own?.item.launchd) return rootRestore.prepare(mac, params);
    const draft = await startupEnable.prepare(mac, { label: own.item.launchd.label, quarantineId: params.quarantineId });
    return { ...draft, admin: false, facts: { ...draft.facts, root: false } };
  },

  check: (mac, prepared) => (isOwn(prepared) ? startupEnable.check(mac, prepared) : rootRestore.check(mac, prepared as Prepared<RestoreWas>)),
  run: (mac, prepared, options) => (isOwn(prepared) ? startupEnable.run(mac, prepared, options) : rootRestore.run(mac, prepared as Prepared<RestoreWas>, options)),
  settled: (mac, prepared) => (isOwn(prepared) ? startupEnable.settled(mac, prepared) : rootRestore.settled(mac, prepared as Prepared<RestoreWas>)),
};
const isOwn = (prepared: Prepared<RestoreWas | EnableWas>): prepared is Prepared<EnableWas> => "caged" in prepared.was;

// ---- The rest ---------------------------------------------------------------------------------------

async function snapshots(mac: Mac): Promise<string[] | null> {
  const { exitCode, stdout } = await mac.run(["/usr/bin/tmutil", "listlocalsnapshots", "/"], { timeoutMs: 15_000 });
  return exitCode === 0 ? stdout.split("\n").map((line) => line.trim()).filter((name) => commands.snapshotDate(name)) : null;
}

export const snapshotDelete: Kind<ActionParams["snapshot_delete"], { name: string }> = {
  admin: true,

  async prepare(mac, { name }) {
    if (!commands.snapshotDate(name)) throw forbidden("That isn't the name of a local Time Machine snapshot.");
    const list = await snapshots(mac);
    if (!list) throw new Refusal("The snapshots can't be listed right now.");
    if (!list.includes(name)) throw new Refusal("No local snapshot has that name.", 404);
    const date = commands.snapshotDate(name)!;
    return {
      text: `Delete the snapshot of ${date.slice(0, 10)}`,
      detail: name,
      impact: `Every local snapshot of ${date} goes, on every disk that is mounted.`,
      undo: "It can't be undone.",
      frees: null,
      targets: [{ kind: "snapshot", name }],
      facts: {},
      commands: [commands.deleteSnapshots(date)],
      was: { name },
    };
  },

  check: async (mac, { was }) => ((await snapshots(mac))?.includes(was.name) ? null : "The snapshot is gone, or they can't be listed."),

  async run(mac, prepared, options) {
    const { name } = prepared.was;
    const before = mac.freeBytes();
    const { failure, ran } = await steps(mac, prepared, [commands.deleteSnapshots(commands.snapshotDate(name)!)], options);
    if (failure) return failure;
    if ((await snapshots(mac))?.includes(name) !== false) return failed("The snapshot is still there, or can't be listed.", { commands: ran });
    return done("The snapshot is deleted.", { changed: { freed: Math.max(0, mac.freeBytes() - before) }, commands: ran });
  },

  settled: async (mac, { was }) => {
    const list = await snapshots(mac);
    return !list ? "unknown" : list.includes(was.name) ? "not done" : "done";
  },
};

export const killRootProcess: Kind<ActionParams["kill_root_process"], ProcessInfo> = {
  admin: true,

  async prepare(mac, params) {
    const { info, targets, facts, detail } = await lookAtProcess(mac, params);
    if (!facts.root) throw new Refusal("That process doesn't belong to root, so it needs no admin password: use process_signal.");
    if (facts.platform) throw forbidden("That is part of macOS. The basement leaves it alone.");
    const name = clean(info.name, 40);
    return {
      text: params.sig === "KILL" ? `Kill ${name}, which runs as root` : `Stop ${name}, which runs as root`,
      detail: `${detail} · ${params.sig}`,
      impact: signalImpact(params.sig),
      undo: "It can't be undone.",
      frees: mac.footprint(info.pid),
      targets,
      facts,
      commands: [commands.signalProcess(params.pid, params.sig)],
      was: info,
    };
  },

  check: async (mac, { was }) => processChanged(mac, was),

  async run(mac, prepared, options) {
    const { was, params } = prepared;
    const signal = params.sig as string;
    const { failure, ran } = await steps(mac, prepared, [commands.signalProcess(was.pid, signal)], options);
    return failure ?? { ...signalOutcome(was, signal, await gone(mac, was, 10_000)), commands: ran };
  },

  settled: async (mac, { was }) => (processChanged(mac, was) ? "done" : "unknown"),
};

/** An action that is always the same commands. */
function fixed(what: { text: string; detail: string; impact: string; commands: string[][]; finish: (output: string) => Outcome }): Kind<Record<string, never>, null> {
  return {
    admin: true,
    prepare: async () => ({ text: what.text, detail: what.detail, impact: what.impact, undo: "There is nothing to undo.", frees: null, targets: [], facts: {}, commands: what.commands, was: null }),
    check: async () => null,
    async run(mac, prepared, options) {
      const { failure, ran, output } = await steps(mac, prepared, what.commands, options);
      return failure ?? { ...what.finish(output), commands: ran };
    },
    settled: async () => "unknown",
  };
}

export const dnsFlush = fixed({
  text: "Forget looked-up addresses (DNS cache)",
  detail: "mDNSResponder",
  impact: "Names of websites are looked up again. Nothing else changes.",
  commands: commands.FLUSH_DNS,
  finish: () => done("The DNS cache is empty."),
});

export const btmDump = fixed({
  text: "Read the whole list of background items",
  detail: "sfltool dumpbtm",
  impact: "It only reads: what macOS lets run in the background, for every user.",
  commands: [commands.DUMP_BACKGROUND_ITEMS],
  finish: (output) => done(`${count(output.split("UUID:").length - 1, "background item")} found.`, { output }),
});
