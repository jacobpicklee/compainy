// The basement's hands: everything it can do to the Mac, once something is allowed. Whether it is
// allowed is decided elsewhere. An action goes through these, in this order:
//
//   const prepared = await hands.prepare(request);  // looks, changes nothing; keep it (it is JSON)
//   …the policy, the owner's yes…
//   const outcome = await hands.run(prepared, { sudo, beforeStep });  // checks again, then does it
//   …later: await hands.undo(outcome.undo)
//
// `prepare` throws a Refusal for what makes no sense or is forbidden whoever asks. `run` never
// throws for what goes wrong on the Mac: that is in the outcome.
import { homedir } from "node:os";
import { join } from "node:path";
import type { Action, ActionRequest, Stowed } from "../../../shared/basement.ts";
import { Refusal, messageOf } from "../../errors.ts";
import { Helper } from "../helper/index.ts";
import { storageClean } from "../storage/clean.ts";
import { AppFinder, FolderWalker, Storage, surroundings } from "../storage/index.ts";
import { adminPaths, btmDump, daemonRemove, dnsFlush, killRootProcess, leftoversQuarantine, quarantineRestore, snapshotDelete } from "./admin.ts";
import { appForceQuit, appLaunch, appQuit, processSignal } from "./apps.ts";
import { Cage } from "./cage.ts";
import { isAdminCommand } from "./commands.ts";
import { lockFile, realMac, runCommand } from "./mac.ts";
import { startupDisable, startupEnable } from "./startup.ts";
import { Sudo, sudoRunner, type LockState, type LockStore, type SudoRunner, type SudoSession, type Unlocked } from "./sudo.ts";
import { runningPaths } from "./system.ts";
import { filesPutBack, filesTrash } from "./trash.ts";
import type { AnyKind, Mac, Outcome, Prepared, RunOptions, Undo } from "./types.ts";
import { failed } from "./words.ts";

export type { LockState, LockStore, SudoSession, Unlocked } from "./sudo.ts";
export type { Facts, Mac, Outcome, Prepared, RunOptions, Target, Undo } from "./types.ts";
export { HelperMissing } from "../helper/index.ts";

const KINDS: Record<Action, AnyKind> = {
  app_launch: appLaunch,
  app_quit: appQuit,
  app_force_quit: appForceQuit,
  process_signal: processSignal,
  storage_clean: storageClean,
  files_trash: filesTrash,
  files_put_back: filesPutBack,
  startup_disable: startupDisable,
  startup_enable: startupEnable,
  daemon_remove: daemonRemove,
  leftovers_quarantine: leftoversQuarantine,
  snapshot_delete: snapshotDelete,
  kill_root_process: killRootProcess,
  quarantine_restore: quarantineRestore,
  dns_flush: dnsFlush,
  btm_dump: btmDump,
};

/** Every action with the schema of its parameters, such as for the tech's tools, and whether it needs the admin password. */
export const ACTIONS = Object.fromEntries(Object.entries(KINDS).map(([action, { params, admin }]) => [action, { params, admin }])) as Record<Action, Pick<AnyKind, "params" | "admin">>;

export interface HandsOptions {
  /** compAIny's data folder. */
  data: string;
  /** Actions only say what they would have done. For `COMPAINY_FAKE=1`. */
  dryRun: boolean;
  /** Why a path is protected, or null. Cleaning leaves protected things out. */
  guarded?: (path: string) => string | null;
  /** Whether something protected is building now. Build caches stay then. */
  building?: () => boolean;
  /** Asked between the parts of a scan. True ends it early. */
  busy?: () => boolean;
  /** Where wrong passwords are counted. A file in the data folder, unless given. */
  locks?: LockStore;
}

/** The outside world, for tests. */
export interface Parts {
  mac: Mac;
  sudo: SudoRunner;
  storage?: Storage;
  stop?: () => Promise<void>;
}

export class Hands {
  private sudo: Sudo;

  constructor(
    private options: Pick<HandsOptions, "dryRun"> & { locks: LockStore },
    private parts: Parts,
  ) {
    const paths = adminPaths(parts.mac);
    this.sudo = new Sudo({ run: parts.sudo, store: options.locks, allowed: (command) => isAdminCommand(command, paths), now: parts.mac.now });
  }

  /** What could be freed: `storage.scan()` looks, `storage.reclaimable()` tells. */
  get storage(): Storage {
    if (!this.parts.storage) throw new Error("There is no storage here.");
    return this.parts.storage;
  }

  /** Looks at what a request would do, and changes nothing. */
  async prepare({ action, params }: ActionRequest): Promise<Prepared> {
    if (!Object.hasOwn(KINDS, action)) throw new Refusal("There is no such action.", 400);
    const kind = KINDS[action];
    const parsed = kind.params.safeParse(params);
    if (!parsed.success) {
      const issue = parsed.error.issues[0]!;
      throw new Refusal(`${issue.path.length > 0 ? `${issue.path.join(".")}: ` : ""}${issue.message}`, 400);
    }
    const draft = await kind.prepare(this.parts.mac, parsed.data);
    return { commands: [], ...draft, action, params: parsed.data as Record<string, unknown>, admin: kind.admin };
  }

  /** Why it isn't what it was when it was prepared, or null. `run` asks this too. */
  check = async (prepared: Prepared): Promise<string | null> => {
    try {
      return await KINDS[prepared.action].check(this.parts.mac, prepared);
    } catch (error) {
      // What can't be checked isn't done.
      return messageOf(error);
    }
  };

  /** Does exactly what was prepared, if it's still the same. One action at a time, please. */
  async run(prepared: Prepared, options: RunOptions = {}): Promise<Outcome> {
    const why = await this.check(prepared);
    if (why) return failed(`Nothing was done. ${why}`, { why: "stale" });
    if (this.options.dryRun) {
      return { ok: true, partial: false, said: `Pretended: ${prepared.text}. Nothing was changed.`, changed: {}, undo: null, pretend: true };
    }
    if (prepared.admin && !options.sudo) return failed("This needs the admin password.", { why: "password" });
    try {
      return await KINDS[prepared.action].run(this.parts.mac, prepared, options);
    } catch (error) {
      return failed(messageOf(error));
    }
  }

  /**
   * Runs an undo from an earlier outcome. It is an ordinary action (`undo.request`), so it can also
   * be prepared and shown first. Throws a Refusal when it can't be undone any more.
   */
  async undo({ request, until }: Undo, options: RunOptions = {}): Promise<Outcome> {
    if (until !== null && until < this.parts.mac.now()) throw new Refusal("It's too late to undo that.");
    return this.run(await this.prepare(request), options);
  }

  /** After a crash in the middle of `run`: whether it was done. */
  settled = (prepared: Prepared): Promise<"done" | "not done" | "unknown"> => KINDS[prepared.action].settled(this.parts.mac, prepared).catch(() => "unknown" as const);

  /**
   * Checks the admin password, and gives what `run` needs for one work order. Takes the bytes over
   * and overwrites them. Always `close` the session, also when something failed.
   */
  async unlock(password: Uint8Array): Promise<Unlocked> {
    if (!this.options.dryRun) return this.sudo.unlock(password);
    password.fill(0);
    const session: SudoSession = { run: () => Promise.reject(new Error("Nothing runs with pretend agents.")), close: async () => {} };
    return { ok: true, session };
  }

  /** Whether admin actions are locked after too many wrong passwords. */
  sudoState = (): LockState => this.sudo.state();

  /** What is in the cage, newest first. */
  cage = (): Stowed[] => this.parts.mac.cage.stowed();

  /** The request that puts something from the cage back. */
  release(id: string): ActionRequest {
    const { cage } = this.parts.mac;
    const held = [...cage.held({ root: false, id }), ...cage.held({ root: true, id })][0];
    if (!held) throw new Refusal("That isn't in the cage any more.", 404);
    if (held.manifest.root) return { action: "quarantine_restore", params: { cageId: id } };
    return { action: "startup_enable", params: { label: held.item.launchd!.label, cageId: id } };
  }

  /** Whether the screen is locked, and for how long nobody touched anything. Null where macOS doesn't tell. */
  screen = () => this.parts.mac.helper.screen();

  /** With the server. */
  stop = async (): Promise<void> => this.parts.stop?.();
}

/** The real ones. The helper is built when it's first needed; call `helper.hello()` to do it early. */
export function openHands({ data, dryRun, guarded = () => null, building = () => false, busy, locks }: HandsOptions): Hands & { helper: Helper } {
  const home = homedir();
  const library = "/Library";
  const own = join(data, "basement");
  const helper = Helper.in(join(own, "helper"));
  const [walker, slow] = [new FolderWalker(false), new FolderWalker(true)];
  const cage = new Cage({ home, data, library, root: join(library, "Application Support/compAIny/cage") });
  const finder = new AppFinder(home, helper);
  const storage = new Storage({
    home,
    library,
    file: join(own, "storage.json"),
    walker: slow,
    run: runCommand,
    busy,
    surroundings: () => surroundings({ home, library, apps: () => finder.all(), running: runningPaths, run: runCommand, now: Date.now }),
  });
  const mac = realMac({ home, data, library, helper, walker, cage, finder, storage, guarded, building });
  const stop = async () => {
    walker.stop();
    slow.stop();
    await helper.stop();
  };
  return Object.assign(new Hands({ dryRun, locks: locks ?? lockFile(join(own, "sudo.json")) }, { mac, sudo: sudoRunner(), storage, stop }), { helper });
}
