// Cleaning what a scan found. Caches are deleted, with the tool's own command where it has one;
// what could be missed goes to the Trash. Only inside the folders categories.ts names.
import { unlinkSync } from "node:fs";
import { basename } from "node:path";
import { z } from "zod";
import { Refusal, messageOf } from "../../errors.ts";
import { canonical, changed, exists, grew, look, measured, realFolder, sameThing, sensitive, within, type Seen } from "../ops/files.ts";
import { realPath } from "../ops/system.ts";
import { forbidden, isOwnData, moveToTrash, putBack, trashable, type Trashed } from "../ops/trash.ts";
import type { Kind, Mac } from "../ops/types.ts";
import { clean, count, done, failed, size, tilde } from "../ops/words.ts";
import { categoryOf, isOffLimits, rootsOf, type Category } from "./categories.ts";
import { ownerBack } from "./leftovers.ts";
import type { StorageItem } from "./scan.ts";

const TOOL_MS = 10 * 60_000;
const BREW_ENV = { HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_ENV_HINTS: "1" };

type Method = { by: "contents" | "trash" } | { by: "tool"; command: string[] };

interface CleanItem {
  id: string;
  category: string;
  gated: boolean;
  method: Method;
  seen: Seen;
}

/** How this one is cleaned, or why it can't be. */
async function methodFor(mac: Mac, category: Category, path: string): Promise<Method | string> {
  if (category.method === "trash") return { by: "trash" };
  const own = (name: string, ...args: string[]): Method => {
    const tool = mac.tool(name);
    return tool ? { by: "tool", command: [tool, ...args] } : { by: "contents" };
  };
  switch (category.id) {
    case "pkg_brew":
      return own("brew", "cleanup", "--prune=all");
    case "pkg_go_build": {
      if (basename(path) !== "mod") return own("go", "clean", "-cache");
      const modules = own("go", "clean", "-modcache");
      return modules.by === "tool" ? modules : "only Go itself can clean it, and Go isn't installed";
    }
    case "pkg_bun":
      return own("bun", "pm", "cache", "rm");
    case "pkg_uv":
      return own("uv", "cache", "prune");
    case "pkg_pip":
      return basename(path) === "pip" ? own("pip3", "cache", "purge") : { by: "contents" };
    case "pkg_npm":
      return own("npm", "cache", "clean", "--force");
    case "pkg_pnpm":
      return own("pnpm", "store", "prune");
    case "pkg_yarn":
      return own("yarn", "cache", "clean");
    case "dev_sim_unavailable": {
      const missing = "Xcode isn't installed, and only it can tell which simulators still work";
      // Without the developer tools, xcrun would open a window to install them.
      if ((await mac.run(["/usr/bin/xcode-select", "-p"], { timeoutMs: 5_000 })).exitCode !== 0) return missing;
      if ((await mac.run(["/usr/bin/xcrun", "-f", "simctl"], { timeoutMs: 10_000 })).exitCode !== 0) return missing;
      return { by: "tool", command: ["/usr/bin/xcrun", "simctl", "delete", "unavailable"] };
    }
  }
  return { by: "contents" };
}

/** A program that runs from an old version that brew cleanup would delete, or null. */
function oldVersionInUse(mac: Mac): string | null {
  for (const program of mac.running()) {
    const [, prefix, name, version] = /^(.+)\/Cellar\/([^/]+)\/([^/]+)\//.exec(program) ?? [];
    if (!prefix) continue;
    const current = realPath(`${prefix}/opt/${name}`);
    if (current && basename(current) !== version) return `${name} ${version}`;
  }
  return null;
}

const oldVersion = (name: string) => `${clean(name)} is running, and it's an old version that Homebrew would delete`;

const MEASURING_MS = 10_000;
/** So that many big folders together don't take forever. */
const budget = (until: number) => Math.max(0, Math.min(2_000, until - Date.now()));

/** Whether the leftover is still one, or why not. */
async function stillLeft(mac: Mac, path: string): Promise<string | null> {
  const leftover = mac.leftovers().find((one) => one.sure !== "low" && one.paths.some((other) => canonical(other) === path));
  if (!leftover) return "it isn't known as a leftover any more";
  const back = ownerBack(await mac.apps(), leftover);
  return back ? `${clean(back.name, 80)} is installed, and this belongs to it` : null;
}

/** Looks at one item. Throws a Refusal when it may not be cleaned. */
async function examine(mac: Mac, category: Category, item: StorageItem, until: number): Promise<CleanItem> {
  const name = tilde(item.path, mac.home);
  const path = canonical(item.path);
  if (item.denied) throw new Refusal(`${name}: ${item.denied}`);
  if (!path) throw new Refusal(`${name} isn't there any more.`, 404);
  const method = await methodFor(mac, category, path);
  if (typeof method === "string") throw new Refusal(`${name}: ${method}.`);
  const roots = rootsOf(category.id, realFolder(mac.home)).map(realFolder);
  // What a tool or a cache is may be the folder itself; what goes to the Trash is always something in it.
  const inside = roots.some((root) => within(path, root) && (method.by !== "trash" || path !== root));
  if (!inside || sensitive(path) || isOffLimits(path, realFolder(mac.home)) || isOwnData(mac, path)) throw forbidden(`${name} isn't in one of the folders that may be cleaned.`);
  if (method.by === "trash" && within(path, realFolder(mac.home))) trashable(mac, path);
  const guarded = mac.guarded(path);
  if (guarded) throw forbidden(`${name} is protected: ${guarded}`);
  if (category.id === "app_leftovers") {
    const why = await stillLeft(mac, path);
    if (why) throw new Refusal(`${name}: ${why}.`);
  }
  const seen = look(path);
  if (!seen) throw new Refusal(`${name} isn't there any more.`, 404);
  if (seen.type === "link" && method.by !== "trash") throw new Refusal(`${name} is only a link.`);
  if (seen.uid !== mac.uid) throw new Refusal(`${name} doesn't belong to you.`);
  // The scan can be a day old. Where there is no time to measure again, its size has to do.
  const now = await measured(seen, mac.walker, budget(until));
  const bytes = seen.type === "folder" && now.entries === null ? item.bytes : now.bytes;
  return { id: item.id, category: category.id, gated: item.gated, method, seen: { ...seen, bytes } };
}

export const storageClean: Kind<{ categories: string[]; items?: string[] }, CleanItem[]> = {
  admin: false,
  params: z.strictObject({
    categories: z.array(z.string().max(60)).min(1).max(10),
    items: z.array(z.string().regex(/^it_[0-9a-f]{8}$/, "That isn't an item's id.")).min(1).max(200).optional(),
  }),

  async prepare(mac, params) {
    const wanted = params.items && new Set(params.items);
    const was: CleanItem[] = [];
    const left: string[] = [];
    let tier: "T1" | "T2" = "T1";
    const names: string[] = [];
    const building = mac.building();
    const until = Date.now() + MEASURING_MS;
    for (const id of new Set(params.categories)) {
      const category = categoryOf(id);
      if (!category) throw new Refusal(`There is no kind of space called ${clean(id, 60)}.`, 404);
      if (category.method === null) throw new Refusal(`${category.name} can't be cleaned from here. ${category.reportOnly}`, 403);
      if (category.method === "trash" && !wanted) throw new Refusal(`${category.name}: each thing has to be chosen, in items.`);
      const found = mac.scanned(id);
      if (!found) throw new Refusal(`${category.name} wasn't scanned yet.`, 404);
      names.push(category.name);
      const inUse = id === "pkg_brew" ? oldVersionInUse(mac) : null;
      for (const item of found) {
        if (wanted && !wanted.delete(item.id)) continue;
        try {
          if (inUse) throw new Refusal(`${oldVersion(inUse)}.`);
          if (item.gated && building) throw new Refusal(`${tilde(item.path, mac.home)}: something protected is building right now and may be using it. Try again when it's done.`);
          was.push(await examine(mac, category, item, until));
          if (item.tier === "T2") tier = "T2";
        } catch (error) {
          // Something that was named is refused with everything; what only came along is left out.
          if (wanted || !(error instanceof Refusal)) throw error;
          left.push(error.message);
        }
      }
    }
    if (wanted && wanted.size > 0) throw new Refusal(`${[...wanted].join(", ")}: not in the last scan of those kinds. Scan again.`, 404);
    if (was.length === 0) throw new Refusal(`There is nothing to clean there now.${left.length > 0 ? ` ${left.join(" ")}` : ""}`, 404);
    const bytes = was.reduce((sum, { seen }) => sum + seen.bytes, 0);
    const trash = was.filter(({ method }) => method.by === "trash").length;
    const tools = new Set(was.flatMap(({ method }) => (method.by === "tool" ? method.command.map((part, index) => (index === 0 ? basename(part) : part)).join(" ") : [])));
    const lines = was.slice(0, 50).map(({ seen }) => `${tilde(seen.path, mac.home)} (${size(seen.bytes)})`);
    return {
      text: `Clean ${names.join(", ")}`,
      detail: [
        ...lines,
        ...(was.length > 50 ? [`and ${was.length - 50} more`] : []),
        ...[...tools].map((command) => `runs ${command}`),
        ...(left.length > 0 ? [`Left out: ${left.slice(0, 10).join(" ")}`] : []),
      ].join("\n"),
      impact: trash === was.length ? "It goes to the Trash. The space is free once you empty it." : trash === 0 ? "It's deleted, and comes back when it's needed." : "Caches are deleted and come back when they're needed. The rest goes to the Trash.",
      undo: trash === was.length ? "It can be put back until the Trash is emptied." : trash === 0 ? "It can't be undone, but caches fill up again by themselves." : "Only what goes to the Trash can be put back.",
      frees: bytes,
      targets: [...params.categories.map((id) => ({ kind: "category" as const, id })), ...was.map(({ seen }) => ({ kind: "path" as const, path: seen.path }))],
      facts: { tier, gated: was.some(({ gated }) => gated) },
      was,
    };
  },

  async check(mac, { was }) {
    const building = mac.building();
    const until = Date.now() + MEASURING_MS;
    const inUse = was.some(({ category }) => category === "pkg_brew") ? oldVersionInUse(mac) : null;
    if (inUse) return `${oldVersion(inUse)}.`;
    for (const { seen, method, gated, category } of was) {
      const name = tilde(seen.path, mac.home);
      if (gated && building) return `${name}: something protected is building right now and may be using it.`;
      const guarded = mac.guarded(seen.path);
      if (guarded) return `${name} is protected: ${guarded}`;
      const now = look(seen.path);
      if (method.by === "trash") {
        const why = (await changed({ ...seen, entries: null }, mac.walker)) ?? (category === "app_leftovers" ? await stillLeft(mac, seen.path) : null);
        if (why) return `${name}: ${why}.`;
      } else {
        // A cache that is gone needs no cleaning, but one behind a link would be another one.
        const real = canonical(seen.path);
        if (real === null || (!now && !exists(seen.path))) continue;
        if (real !== seen.path || !sameThing(seen, now) || now!.uid !== seen.uid) return `${name}: something else is at that path now.`;
      }
      if (seen.type === "folder" && now) {
        const { bytes, entries } = await measured(now, mac.walker, budget(until));
        if (entries !== null && grew(seen.bytes, bytes, 0.1)) return `${name}: it grew from ${size(seen.bytes)} to ${size(bytes)} since.`;
      }
    }
    return null;
  },

  async run(mac, { was }, { beforeStep }) {
    const before = mac.freeBytes();
    const moved: Trashed[] = [];
    const paths: string[] = [];
    const errors: string[] = [];
    const ran = new Map<string, string | null>();
    let [deleted, trashed, stopped] = [0, 0, false];
    for (const { seen, method, category } of was) {
      try {
        beforeStep?.();
      } catch (error) {
        errors.push(messageOf(error));
        stopped = true;
        break;
      }
      try {
        if (method.by === "trash") {
          moved.push(await moveToTrash(mac, seen));
          trashed += seen.bytes;
        } else {
          let error: string | null;
          if (method.by === "tool") {
            const key = method.command.join("\0");
            // One command can clean two folders. Then it runs once.
            if (!ran.has(key)) ran.set(key, await useTool(mac, method.command, category));
            error = ran.get(key)!;
          } else error = await empty(mac, seen);
          if (error) throw new Error(error);
          deleted += seen.bytes;
        }
        paths.push(seen.path);
      } catch (error) {
        errors.push(`${tilde(seen.path, mac.home)}: ${messageOf(error)}`);
      }
    }
    // Copies can share their space, so only the disk knows what it really gave. It can also give it
    // back a little later: then the size from the scan has to do.
    const gained = mac.freeBytes() - before;
    const estimated = deleted > 0 && gained <= 0;
    const freed = estimated ? deleted : Math.max(0, gained);
    const said = [
      ...(deleted > 0 || ran.size > 0 ? [`${estimated ? "About " : ""}${size(freed)} freed.`] : []),
      ...(moved.length > 0 ? [`${count(moved.length, "thing")} went to the Trash (${size(trashed)}). That space is free once you empty it.`] : []),
    ];
    const more = {
      changed: { paths, ...(deleted > 0 ? { freed, ...(estimated ? { estimated } : {}) } : {}), ...(moved.length > 0 ? { trashed } : {}) },
      undo: moved.length > 0 ? putBack(mac, moved) : null,
    };
    if (errors.length === 0) return done(said.join(" "), more);
    return failed([`${paths.length} of ${was.length} cleaned.`, ...(paths.length > 0 ? said : []), ...errors.slice(0, 5)].join(" "), { ...more, partial: paths.length > 0, why: stopped ? "stopped" : "failed" });
  },

  async settled(_mac, { was }) {
    const files = was.filter(({ method }) => method.by === "trash");
    const there = files.filter(({ seen }) => sameThing(seen, look(seen.path))).length;
    // Cleaning a cache twice does no harm.
    if (there === files.length) return "not done";
    return there === 0 && files.length === was.length ? "done" : "unknown";
  },
};

async function useTool(mac: Mac, command: string[], category: string): Promise<string | null> {
  const { exitCode, stderr } = await mac.run(command, { timeoutMs: TOOL_MS, env: category === "pkg_brew" ? BREW_ENV : {} });
  if (exitCode === 0) return null;
  if (exitCode < 0) return `${basename(command[0]!)} didn't end in time.`;
  return `${basename(command[0]!)} ended with ${exitCode}${stderr.trim() ? `: ${clean(stderr.trim(), 200)}` : "."}`;
}

async function empty(mac: Mac, seen: Seen): Promise<string | null> {
  if (!exists(seen.path)) return null;
  if (canonical(seen.path) !== seen.path || !sameThing(seen, look(seen.path))) return "Something else is at that path now.";
  if (seen.type === "folder") return (await mac.walker.empty(seen.path, seen.dev, seen.ino)).error;
  unlinkSync(seen.path);
  return null;
}
