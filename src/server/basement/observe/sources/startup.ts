// What starts by itself: launch agents and daemons, login items, and what apps start in the
// background. For each, whether its program and the app it belongs to are still there.
import { dlopen, FFIType as T, type Pointer, ptr } from "bun:ffi";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, join } from "node:path";
import type { StartupItem } from "../../../../shared/basement.ts";
import type { Item } from "../../store.ts";
import { every, type Look, type Source } from "../inventory.ts";
import { appOf } from "../processes.ts";
import { type Dict, readPlist, string, strings } from "../plist.ts";
import type { Run } from "../run.ts";
import type { App } from "./apps.ts";

export type Startup = Item & Omit<StartupItem, "protected" | "disabledHere" | "id"> & {
  /** The launchd label, or the login item's path. */
  key: string;
  /** Its property list, if it has one. */
  plist: string | null;
  /** The script that its program runs. */
  script: string | null;
  /** While it runs. */
  pid: number | null;
};

export const INTERPRETERS = new Set(["sh", "bash", "zsh", "dash", "fish", "env", "bun", "node", "deno", "python", "python3", "perl", "ruby", "osascript"]);

/** Reads the lines of `launchctl print` that are about the job itself. */
export function jobOf(out: string): { program: string | null; pid: number | null } {
  const field = (name: string) => new RegExp(`^\\t${name} = (.*)$`, "m").exec(out)?.[1] ?? null;
  return { program: field("program"), pid: Number(field("pid")) || null };
}

/** Reads `launchctl print-disabled`: labels that were turned on or off. */
export const switches = (out: string) => new Map([...out.matchAll(/^\s*"(.+)" => (enabled|disabled|true|false)$/gm)].map(([, label, state]) => [label!, state === "enabled" || state === "false"]));

/** Whether an app with this id is installed, or one that it's a part of. */
export function hasApp(apps: Pick<App, "bundleId">[], id: string): boolean {
  const wanted = id.toLowerCase();
  return apps.some(({ bundleId }) => {
    const one = bundleId.toLowerCase();
    return one !== "" && (one === wanted || wanted.startsWith(`${one}.`) || one.startsWith(`${wanted}.`));
  });
}

/** The apps that a helper with admin rights works for, as it says itself. */
async function clientsOf(run: Run, program: string): Promise<string[]> {
  const { out } = await run(["/bin/launchctl", "plist", "__TEXT,__info_plist", program], { timeout: 5000 });
  const at = out.indexOf("SMAuthorizedClients");
  return at < 0 ? [] : [...out.slice(at).matchAll(/identifier\s+\\?"?([\w.-]+)/g)].map(([, id]) => id!);
}

interface Place {
  folder: string;
  kind: "launch_agent" | "launch_daemon" | "background_item";
}
const HELPERS = "/Library/PrivilegedHelperTools/";

async function jobIn({ run }: Look, apps: App[], { folder, kind }: Place, file: string, on: Map<string, boolean>): Promise<Startup> {
  const path = join(folder, file);
  // Some may only be read by root. launchd still says what their program is.
  const plist: Dict = (await readPlist(path)) ?? {};
  const label = string(plist.Label) || basename(file, ".plist");
  const root = kind === "launch_daemon";
  const job = jobOf((await run(["/bin/launchctl", "print", `${root ? "system" : `gui/${process.getuid!()}`}/${label}`], { timeout: 4000 })).out);
  const args = strings(plist.ProgramArguments);
  const owner = appOf(folder);
  const bundled = string(plist.BundleProgram);
  const program = string(plist.Program) || args[0] || (bundled && owner ? join(owner, bundled) : "") || job.program;
  const script = program && INTERPRETERS.has(basename(program)) ? (args.slice(1).find((arg) => arg.startsWith("/")) ?? null) : null;
  // A name without a folder is looked for along the PATH, so nothing is known about it.
  const missing = [program, script].some((one) => one?.startsWith("/") && !existsSync(one));

  const inside = program ? appOf(program) : null;
  const ids = strings(plist.AssociatedBundleIdentifiers);
  if (program?.startsWith(HELPERS)) {
    if (!missing) ids.push(...(await clientsOf(run, program)));
    // What it's called says whose it is, too.
    if (!ids.length) ids.push(label);
  }
  const hasOwner = ids.length > 0 && !ids.some((id) => hasApp(apps, id)) && !(inside && existsSync(inside));
  // Without the list of apps, no app can be said to be gone.
  const orphan = missing || (hasOwner && apps.length > 0);
  const byOwner = !inside && !ids.length && !/^\/(Library|opt|usr\/local)\//.test(script ?? program ?? "");
  return {
    key: label, name: label, kind, program: script ?? program ?? null, plist: path, script, pid: job.pid, root, orphan,
    on: on.get(label) ?? plist.Disabled !== true,
    from: label.startsWith("com.apple.") ? "apple" : orphan ? "gone_app" : byOwner ? "owner" : "app",
  };
}

const list = async (folder: string, ending: string) => (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(ending)).sort();

/**
 * The login items the owner chose, asked from macOS's own list. The call is old, but the newer ways
 * need an admin password or raise a question on the screen.
 */
export function loginItems(): { name: string; path: string }[] {
  const { symbols: c } = dlopen("/System/Library/Frameworks/CoreServices.framework/CoreServices", {
    LSSharedFileListCreate: { args: [T.ptr, T.ptr, T.ptr], returns: T.ptr },
    LSSharedFileListCopySnapshot: { args: [T.ptr, T.ptr], returns: T.ptr },
    LSSharedFileListItemCopyResolvedURL: { args: [T.ptr, T.u32, T.ptr], returns: T.ptr },
  });
  const { symbols: cf } = dlopen("/System/Library/Frameworks/CoreFoundation.framework/CoreFoundation", {
    CFStringCreateWithCString: { args: [T.ptr, T.ptr, T.u32], returns: T.ptr },
    CFArrayGetCount: { args: [T.ptr], returns: T.i64_fast },
    CFArrayGetValueAtIndex: { args: [T.ptr, T.i64_fast], returns: T.ptr },
    CFURLGetFileSystemRepresentation: { args: [T.ptr, T.bool, T.ptr, T.i64_fast], returns: T.bool },
    CFRelease: { args: [T.ptr], returns: T.void },
  });
  const which = cf.CFStringCreateWithCString(null, ptr(Buffer.from("com.apple.LSSharedFileList.SessionLoginItems\0")), 0x08000100) as Pointer;
  const items = c.LSSharedFileListCreate(null, which, null);
  cf.CFRelease(which);
  if (!items) return [];
  const all = c.LSSharedFileListCopySnapshot(items, ptr(new Uint32Array(1)));
  const found: { name: string; path: string }[] = [];
  const path = Buffer.alloc(1024);
  for (let i = 0; all && i < Number(cf.CFArrayGetCount(all)); i++) {
    // Without asking the owner anything, and without connecting to a disk that isn't there.
    const url = c.LSSharedFileListItemCopyResolvedURL(cf.CFArrayGetValueAtIndex(all, i), 3, null);
    if (!url) continue;
    if (cf.CFURLGetFileSystemRepresentation(url, true, ptr(path), path.length)) {
      const text = path.toString("utf8", 0, path.indexOf(0));
      found.push({ name: basename(text, ".app"), path: text });
    }
    cf.CFRelease(url);
  }
  if (all) cf.CFRelease(all);
  cf.CFRelease(items);
  return found;
}

export interface StartupOptions {
  home?: string;
  /** Where the shared launch agents and daemons are. */
  library?: string;
  login?: () => { name: string; path: string }[];
}

export const startup = ({ home = homedir(), library = "/Library", login = loginItems }: StartupOptions = {}): Source<Startup> => {
  const places: Place[] = [
    { folder: join(home, "Library", "LaunchAgents"), kind: "launch_agent" },
    { folder: join(library, "LaunchAgents"), kind: "launch_agent" },
    { folder: join(library, "LaunchDaemons"), kind: "launch_daemon" },
  ];
  return {
    id: "startup",
    part: "startup",
    every: every.hours(1),
    timeout: 60_000,
    watch: places.map(({ folder }) => folder),
    passing: ["pid"],
    async look(look) {
      const apps = look.last<App>("apps");
      const user = switches((await look.run(["/bin/launchctl", "print-disabled", `gui/${process.getuid!()}`], { timeout: 4000 })).out);
      const system = switches((await look.run(["/bin/launchctl", "print-disabled", "system"], { timeout: 4000 })).out);
      const on = (kind: Place["kind"]) => (kind === "launch_daemon" ? system : user);
      const found = new Map<string, Startup>();
      for (const place of places) {
        for (const file of await list(place.folder, ".plist")) {
          const item = await jobIn(look, apps, place, file, on(place.kind));
          found.set(item.key, item);
        }
      }
      // What apps bring along only counts once it was turned on or off: before that, macOS doesn't know it.
      for (const { path, system: apple } of apps) {
        if (apple) continue;
        const folder = join(path, "Contents", "Library", "LaunchAgents");
        for (const file of await list(folder, ".plist")) {
          const item = await jobIn(look, apps, { folder, kind: "background_item" }, file, user);
          if (user.has(item.key) || item.pid) found.set(item.key, item);
        }
        const helpers = join(path, "Contents", "Library", "LoginItems");
        for (const helper of await list(helpers, ".app")) {
          const id = string((await readPlist(join(helpers, helper, "Contents", "Info.plist")))?.CFBundleIdentifier);
          if (!user.has(id)) continue;
          found.set(id, { key: id, name: basename(helper, ".app"), kind: "background_item", program: join(helpers, helper), plist: null, script: null, pid: null, root: false, orphan: false, on: user.get(id)!, from: "app" });
        }
      }
      for (const { name, path } of login()) {
        const orphan = !existsSync(path);
        found.set(path, { key: path, name, kind: "login_item", program: path, plist: null, script: null, pid: null, root: false, orphan, on: true, from: orphan ? "gone_app" : "app" });
      }
      return [...found.values()];
    },
    tell: (kind, item, before) =>
      kind === "added" ? `New startup item: ${item.name}` : kind === "removed" ? `Startup item gone: ${item.name}` : before!.on !== item.on ? `Startup item turned ${item.on ? "on" : "off"}: ${item.name}` : before!.program !== item.program ? `Startup item runs another program: ${item.name}, now ${item.program}` : null,
  };
};
