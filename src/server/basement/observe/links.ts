// The part of the protected set that is in files: which folders are protected, which installed
// programs and launch agents belong to a project there, and what projects seem to need. It reads
// two levels of folders and a handful of named files, and walks through nothing.
import { createHash } from "node:crypto";
import { type Dirent, existsSync, type Stats } from "node:fs";
import { readdir, readFile, realpath, stat } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize } from "node:path";
import { z } from "zod";
import type { Guarded, Protection } from "../../../shared/basement.ts";
import type { Kept } from "../store.ts";
import { type Dict, parsePlist, string, strings } from "./plist.ts";
import { appOf, isApple } from "./processes.ts";

/** Why something is protected. */
export type Why =
  /** macOS's essentials, and compAIny itself. */
  | "always"
  /** In ~/.t3, compAIny's data folder or a floor's checkout. */
  | "t3_tree"
  /** Installed from a project there, or started at login for one. */
  | "installed_build"
  /** Added or confirmed by the owner. */
  | "manual"
  | "running_from_project"
  | "descendant"
  | "ancestor"
  /** Something protected is connected to it. */
  | "runtime_dependency"
  /** A program that something protected runs. */
  | "toolchain";

/** When there are several reasons, the first of these is told. */
const ORDER: Why[] = ["always", "t3_tree", "installed_build", "manual", "running_from_project", "descendant", "ancestor", "runtime_dependency", "toolchain"];
export const rank = (why: Why) => ORDER.indexOf(why);

export interface Mark extends Protection {
  code: Why;
}

export interface Tree {
  path: string;
  /** The path as it's compared. */
  key: string;
  entry: Guarded;
  /** "the Kitty floor", for a reason. */
  what: string;
}
export interface Links {
  entries: Guarded[];
  trees: Tree[];
  files: { path: string; mark: Mark }[];
  labels: { label: string; mark: Mark }[];
  suggested: Kept[];
}
export interface Place {
  /** The owner's home folder. */
  home: string;
  /** compAIny's data folder. */
  data: string;
  companies: { id: string; name: string; repoPath: string }[];
  listeners: { port: number; path: string | null; pid: number | null }[];
  /** What launchd runs, as far as it's known. */
  jobs: { label: string; pid: number | null }[];
}

/** To compare paths: macOS's disks ignore case. */
export const plain = (path: string) => normalize(path).replace(/(.)\/$/, "$1").toLowerCase();
export const within = (path: string, folder: string) => path === folder || path.startsWith(folder === "/" ? "/" : `${folder}/`);
export const realOf = (path: string) => realpath(path).catch(() => path);

/** The innermost of the folders that a path is in. */
export function treeOf(trees: Tree[], path: string): Tree | null {
  const wanted = plain(path);
  let best: Tree | null = null;
  for (const tree of trees) if (within(wanted, tree.key) && (!best || tree.key.length > best.key.length)) best = tree;
  return best;
}

export const INTERPRETER = /^(sh|bash|zsh|dash|fish|env|bun|node|deno|python[\d.]*|perl|ruby|osascript)$/i;
const RUNNERS = /^(npx|bunx|uvx?|pnpm|yarn|npm|docker|cargo|go)$/;

// ---- Files that are read again only when they changed

type Seen = { time: number; size: number; value: unknown };
export class Files {
  private seen = new Map<string, Seen>();

  async read<T>(path: string, parse: (bytes: Buffer) => T, most = 1024 ** 2): Promise<T | null> {
    const found = await stat(path).catch(() => null);
    if (!found?.isFile() || found.size > most) return null;
    return this.once(path, found, async () => {
      try {
        return parse(await readFile(path));
      } catch {
        return null;
      }
    });
  }

  hash(path: string, found: Stats): Promise<string | null> {
    return this.once(`hash:${path}`, found, async () => {
      const hash = createHash("sha256");
      try {
        for await (const chunk of Bun.file(path).stream()) hash.update(chunk);
      } catch {
        return null;
      }
      return hash.digest("hex");
    });
  }

  private async once<T>(key: string, { mtimeMs: time, size }: Stats, read: () => Promise<T>): Promise<T> {
    const seen = this.seen.get(key);
    if (seen?.time === time && seen.size === size) return seen.value as T;
    const value = await read();
    this.seen.set(key, { time, size, value });
    return value;
  }
}

const folders = async (path: string) => (await readdir(path, { withFileTypes: true }).catch((): Dirent[] => [])).filter((entry) => (entry.isDirectory() || entry.isSymbolicLink()) && !entry.name.startsWith("."));

// ---- What a project calls its programs

const cargo = z.object({
  package: z.object({ name: z.string() }).partial().optional(),
  bin: z.array(z.object({ name: z.string().optional() })).optional(),
  workspace: z.object({ members: z.array(z.string()).optional() }).optional(),
});
const npm = z.object({ name: z.string().optional(), bin: z.union([z.string(), z.record(z.string(), z.string())]).optional(), workspaces: z.union([z.array(z.string()), z.object({ packages: z.array(z.string()).optional() })]).optional() });
const python = z.object({ project: z.object({ name: z.string() }).partial().optional() });

type Manifest = { names: string[]; members: string[] };
const MANIFESTS: Record<string, (text: string) => Manifest> = {
  "Cargo.toml": (text) => {
    const { package: own, bin = [], workspace } = cargo.parse(Bun.TOML.parse(text));
    return { names: [own?.name ?? "", ...bin.map(({ name = "" }) => name)], members: workspace?.members ?? [] };
  },
  "package.json": (text) => {
    const { name = "", bin, workspaces = [] } = npm.parse(JSON.parse(text));
    return { names: [name.split("/").at(-1)!, ...(typeof bin === "object" ? Object.keys(bin) : [])], members: Array.isArray(workspaces) ? workspaces : (workspaces.packages ?? []) };
  },
  "go.mod": (text) => ({ names: [/^module\s+"?([^\s"]+)/m.exec(text)?.[1]?.split("/").at(-1) ?? ""], members: [] }),
  "pyproject.toml": (text) => ({ names: [python.parse(Bun.TOML.parse(text)).project?.name ?? ""], members: [] }),
};
const SKIP = new Set(["node_modules", "target", "dist", "vendor", "build", "venv"]);

/** Adds the names of the programs made in a folder and in its members, and the folders they're in. */
async function identify(files: Files, folder: string, names: Set<string>, places: string[], depth = 0): Promise<void> {
  if (depth > 3 || places.length > 60) return;
  const found = (await Promise.all(Object.entries(MANIFESTS).map(([name, parse]) => files.read(join(folder, name), (bytes) => parse(bytes.toString("utf8")))))).filter((one) => one !== null);
  if (found.length) places.push(folder);
  for (const name of found.flatMap(({ names }) => names)) if (name) names.add(name);
  for (const pattern of found.flatMap(({ members }) => members)) {
    if (isAbsolute(pattern) || pattern.includes("..")) continue;
    // Only "crates/*" and names: more isn't needed to know what a project makes.
    const under = pattern.endsWith("/*") ? (await folders(join(folder, pattern.slice(0, -2)))).map(({ name }) => join(folder, pattern.slice(0, -2), name)) : pattern.includes("*") ? [] : [join(folder, pattern)];
    for (const member of under.slice(0, 64)) await identify(files, member, names, places, depth + 1);
  }
  // A folder of several projects.
  if (depth === 0 && !found.length) for (const { name } of (await folders(folder)).slice(0, 60)) if (!SKIP.has(name)) await identify(files, join(folder, name), names, places, 1);
}

// ---- Everything together

interface Project {
  entry: Guarded;
  what: string;
  folder: string;
}

export async function findLinks(files: Files, place: Place): Promise<Links> {
  const { home, data, companies } = place;
  const entries: Guarded[] = [];
  const trees: Tree[] = [];
  const projects: Project[] = [];
  const enter = (entry: Omit<Guarded, "manual">) => {
    const full = { ...entry, manual: false };
    entries.push(full);
    return full;
  };
  const plant = async (path: string, entry: Guarded, what: string) => {
    for (const one of new Set([path, await realOf(path)])) trees.push({ path: one, key: plain(one), entry, what });
  };

  const office = enter({ id: "compainy", name: "compAIny", to: "service", why: "The building itself: its server, its data and its agents" });
  for (const path of new Set([data, join(home, ".compainy")])) await plant(path, office, "compAIny's data");

  const t3 = join(home, ".t3");
  const code = { id: "t3", name: "T3 Code", to: "t3", why: "Everything under ~/.t3: projects, worktrees and the runtime", manual: false } satisfies Guarded;
  if (existsSync(t3)) entries.push(code);
  await plant(t3, code, "T3 Code's files");

  const t3Projects = join(t3, "projects");
  const taken = new Set<string>();
  for (const { id, name, repoPath } of companies) {
    // Somebody could have the whole home folder in git, but then not all of it is the project.
    if (within(plain(home), plain(repoPath))) continue;
    const entry = enter({ id: `floor:${id}`, name, to: "floor", why: "A compAIny floor: its checkout, worktrees and the builds of its agents", companyId: id });
    const what = `the ${name} floor`;
    await plant(repoPath, entry, what);
    await plant(join(data, "worktrees", id), entry, what);
    if (plain(dirname(repoPath)) === plain(t3Projects)) {
      taken.add(basename(repoPath));
      await plant(join(t3, "worktrees", basename(repoPath)), entry, what);
    }
    projects.push({ entry, what, folder: repoPath });
  }
  const named = new Set([...(await folders(t3Projects)), ...(await folders(join(t3, "worktrees")))].map(({ name }) => name));
  for (const name of [...named].sort()) {
    if (taken.has(name)) continue;
    const entry = enter({ id: `project:${name}`, name, to: "t3", why: "A T3 project, with its worktrees" });
    const [folder, worktrees] = [join(t3Projects, name), join(t3, "worktrees", name)];
    const what = `the ${name} project`;
    await plant(folder, entry, what);
    await plant(worktrees, entry, what);
    if (existsSync(folder)) projects.push({ entry, what, folder });
    // Without a folder of its own, its worktrees say what it makes.
    else for (const worktree of await folders(worktrees)) projects.push({ entry, what, folder: join(worktrees, worktree.name) });
  }

  const links: Links = { entries, trees, files: [], labels: [], suggested: [] };
  const builds = await findBuilds(files, home, projects, links);
  await findLabels(files, home, builds, links);
  await findServers(files, place, projects, links);
  return links;
}

/** What names programs that were installed from a project. */
type Builds = Map<string, Guarded>;

async function findBuilds(files: Files, home: string, projects: Project[], links: Links): Promise<Builds> {
  const makers = new Map<string, { project: Project; places: string[] }[]>();
  for (const project of projects.slice(0, 200)) {
    const [names, places] = [new Set<string>(), [] as string[]];
    await identify(files, project.folder, names, places);
    for (const name of names) makers.set(name, [...(makers.get(name) ?? []), { project, places }]);
  }
  const sources = await cargoSources(files, home);
  const builds: Builds = new Map();
  for (const folder of [join(home, ".local", "bin"), join(home, ".cargo", "bin")]) {
    for (const name of (await readdir(folder).catch(() => [])).slice(0, 400)) {
      const path = join(folder, name);
      const real = await realOf(path);
      const found = await stat(real).catch(() => null);
      if (!found?.isFile()) continue;
      const belongs = (what: string, how: string) => {
        const entry: Guarded = { id: `build:${name}`, name, to: "service", why: `${how} ${what}`, manual: false };
        links.entries.push(entry);
        const mark: Mark = { code: "installed_build", reason: entry.why, guardedId: entry.id };
        for (const one of new Set([path, real])) {
          links.files.push({ path: one, mark });
          builds.set(plain(one), entry);
        }
      };
      const inside = treeOf(links.trees, real);
      const source = sources.get(name) && treeOf(links.trees, await realOf(sources.get(name)!));
      if (inside) {
        belongs(inside.what, "Leads into");
        continue;
      }
      if (source) {
        belongs(source.what, "Installed by cargo from");
        continue;
      }
      const candidates = makers.get(name) ?? [];
      const maker = await findAsync(candidates, ({ places }) => sameAsBuild(files, real, found, name, places));
      if (maker) belongs(maker.project.what, "Installed from a build of");
      else if (candidates[0]) links.suggested.push({ id: `path:${real}`, kind: "path", key: real, name, why: `Its name matches a program of ${candidates[0].project.what}, but it's no copy of a build there. Does it belong to it?` });
    }
  }
  return builds;
}

async function findAsync<T>(all: T[], is: (one: T) => Promise<boolean>): Promise<T | null> {
  for (const one of all) if (await is(one)) return one;
  return null;
}

async function sameAsBuild(files: Files, path: string, found: Stats, name: string, places: string[]): Promise<boolean> {
  for (const place of places) {
    for (const folder of ["target/release", "target/debug", "dist", "bin", "build"]) {
      const output = join(place, folder, name);
      const other = await stat(output).catch(() => null);
      if (!other?.isFile() || other.size !== found.size || other.size > 512 * 1024 ** 2) continue;
      const hash = await files.hash(path, found);
      if (hash !== null && hash === (await files.hash(output, other))) return true;
    }
  }
  return false;
}

/** Programs that cargo installed from a folder on this Mac, with the folder. */
async function cargoSources(files: Files, home: string): Promise<Map<string, string>> {
  const schema = z.object({ installs: z.record(z.string(), z.object({ bins: z.array(z.string()) })) });
  const found = await files.read(join(home, ".cargo", ".crates2.json"), (bytes) => schema.parse(JSON.parse(bytes.toString("utf8"))));
  return new Map(
    Object.entries(found?.installs ?? {}).flatMap(([crate, { bins }]) => {
      const source = /\(path\+file:\/\/([^)#]+)/.exec(crate)?.[1];
      return source ? bins.map((bin) => [bin, decodeURIComponent(source)] as const) : [];
    }),
  );
}

// ---- Launch agents

async function findLabels(files: Files, home: string, builds: Builds, links: Links) {
  const folder = join(home, "Library", "LaunchAgents");
  for (const file of (await readdir(folder).catch(() => [])).filter((name) => name.endsWith(".plist")).slice(0, 400)) {
    const path = join(folder, file);
    const plist = await files.read(path, parsePlist, 256 * 1024);
    const label = plist && string(plist.Label);
    if (!label) continue;
    const args = strings(plist.ProgramArguments);
    const program = string(plist.Program) || args[0] || "";
    const tree = label.toLowerCase().startsWith("com.t3tools.t3code.") ? links.trees.find(({ entry }) => entry.id === "t3") : await mentioned(files, home, plist, links.trees);
    let entry = builds.get(plain(program));
    if (entry) entry.why += ", with a launch agent of its own";
    else if (tree) {
      entry = tree.entry;
      // A project's own service has a place of its own in the room. compAIny and T3 Code are one with theirs.
      if (entry.id !== "compainy" && entry.id !== "t3") links.entries.push((entry = { id: `startup:${label}`, name: label, to: "service", why: `A launch agent of ${tree.what}`, manual: false }));
    } else continue;
    const mark: Mark = { code: "installed_build", reason: entry.id.startsWith("startup:") ? entry.why : `A launch agent of ${tree?.what ?? entry.name}`, guardedId: entry.id };
    links.labels.push({ label, mark });
    links.files.push({ path, mark });
    // A program that only does this is part of it. A shell, or one of Homebrew's, does other things too.
    if (isAbsolute(program) && !INTERPRETER.test(basename(program)) && !isApple(program)) links.files.push({ path: await realOf(program), mark });
  }
}

/** The protected folder that a launch agent names, or a script that it runs. */
async function mentioned(files: Files, home: string, plist: Dict, trees: Tree[]): Promise<Tree | null> {
  const args = strings(plist.ProgramArguments);
  const words = [string(plist.Program), string(plist.WorkingDirectory), ...args].flatMap((word) => [word, word.slice(word.indexOf("=") + 1)]);
  let found: Tree | null = null;
  for (const word of words) found ??= isAbsolute(expand(home, word)) ? treeOf(trees, expand(home, word)) : null;
  // What a script names says more than where the script is: compAIny's is in its data folder either way.
  if (found || !args[0] || !INTERPRETER.test(basename(args[0]))) return found;
  for (const script of args.slice(1).filter(isAbsolute)) {
    const text = await files.read(script, (bytes) => bytes.toString("utf8"), 16 * 1024);
    for (const path of text?.replace(/~\/|\$HOME\/|\$\{HOME\}\//g, `${home}/`).match(/\/[^\s"';&|)(<>`]+/g) ?? []) found ??= treeOf(trees, path);
  }
  return found;
}

export const expand = (home: string, path: string) => (path === "~" ? home : path.startsWith("~/") ? join(home, path.slice(2)) : path);

// ---- MCP servers, which projects need but nothing proves

// Their environment isn't even parsed: it can have secrets.
const servers = z.record(z.string(), z.object({ command: z.string().optional().catch(undefined), args: z.array(z.string()).optional().catch(undefined), url: z.string().optional().catch(undefined) })).optional().catch(undefined);
type Server = NonNullable<z.infer<typeof servers>>[string];
const config = z.object({ mcpServers: servers, projects: z.record(z.string(), z.object({ mcpServers: servers })).optional().catch(undefined) });

async function findServers(files: Files, { home, listeners }: Place, projects: Project[], links: Links) {
  const suggest = async (name: string, server: Server, whose: string) => {
    const program = programOf(home, server) ?? portOf(server, listeners);
    if (!program) return;
    const real = await realOf(program);
    if (isApple(real) || treeOf(links.trees, real)) return;
    const app = appOf(real);
    const bundleId = app && string((await files.read(join(app, "Contents", "Info.plist"), parsePlist))?.CFBundleIdentifier);
    const kept: Pick<Kept, "kind" | "key" | "name"> = bundleId ? { kind: "app", key: bundleId, name: basename(app, ".app") } : { kind: "path", key: app ?? real, name: basename(app ?? real, ".app") };
    const id = `${kept.kind}:${kept.key}`;
    if (!links.suggested.some((one) => one.id === id)) links.suggested.push({ id, ...kept, why: `The MCP server "${name}" of ${whose} runs it. Should it be protected?` });
  };
  const parse = (bytes: Buffer) => config.parse(JSON.parse(bytes.toString("utf8")));
  for (const { folder, what } of projects) {
    const found = await files.read(join(folder, ".mcp.json"), parse, 256 * 1024);
    for (const [name, server] of Object.entries(found?.mcpServers ?? {})) await suggest(name, server, what);
  }
  const claude = await files.read(join(home, ".claude.json"), parse, 8 * 1024 ** 2);
  for (const [name, server] of Object.entries(claude?.mcpServers ?? {})) await suggest(name, server, "your own Claude Code");
  for (const [path, project] of Object.entries(claude?.projects ?? {})) {
    const tree = treeOf(links.trees, path);
    if (tree) for (const [name, server] of Object.entries(project.mcpServers ?? {})) await suggest(name, server, tree.what);
  }
}

function programOf(home: string, { command = "", args = [] }: Server): string | null {
  const path = expand(home, command);
  if (path && !INTERPRETER.test(basename(path)) && !RUNNERS.test(basename(path))) {
    if (isAbsolute(path)) return path;
    return [".local/bin", ".cargo/bin"].map((folder) => join(home, folder, path)).find((one) => !path.includes("/") && existsSync(one)) ?? null;
  }
  return args.map((arg) => expand(home, arg)).find((arg) => isAbsolute(arg) && existsSync(arg)) ?? null;
}

function portOf({ url }: Server, listeners: Place["listeners"]): string | null {
  const at = url ? URL.parse(url) : null;
  if (!at || !["localhost", "127.0.0.1", "[::1]"].includes(at.hostname)) return null;
  return listeners.find(({ port }) => port === Number(at.port))?.path ?? null;
}
