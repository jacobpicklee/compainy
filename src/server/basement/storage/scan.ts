// Looks for space that could be freed: names and sizes, never what is in a file. At the lowest
// priority and with a time limit, one kind after the other, so a long scan shows something soon.
import { createHash } from "node:crypto";
import { lstatSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import type { Reclaimable } from "../../../shared/basement.ts";
import { messageOf } from "../../errors.ts";
import { sensitive, skipped } from "../ops/files.ts";
import type { Ran } from "../ops/types.ts";
import { DAY, tilde } from "../ops/words.ts";
import { CATEGORIES, type Category } from "./categories.ts";
import { findLeftovers, type Leftover, type Measure, type Surroundings } from "./leftovers.ts";
import type { Walker } from "./walker.ts";

const ALL_MS = 120_000;
const EACH_MS = 30_000;
const LEFTOVERS_MS = 120_000;
const MAX_ITEMS = 500;
const GB = 1 << 30;
const INSTALLER = /\.(dmg|pkg|zip|iso)$/i;
const INSTALLER_AGE = 60 * DAY;
const OLD_FILE_DAYS = 180;
/** Kinds with several folders in Library/Caches of their own, so they aren't counted twice. */
const OTHERS_CACHES = new Set(["homebrew", "go-build", "cargo-xwin", "pip", "pypoetry", "yarn", "cloudkit", "geoservices", "familycircle", "familycircled"]);
const NEEDS_ACCESS = "macOS doesn't let compAIny look there. Give it Full Disk Access in System Settings, under Privacy & Security.";

export interface StorageItem {
  /** `it_` and 8 hex digits, always the same for a path. */
  id: string;
  path: string;
  bytes: number;
  /** When something in it last changed. */
  newest: number | null;
  tier: "T1" | "T2";
  /** A build may be using it. */
  gated: boolean;
  /** Why it can't be cleaned, such as no permission to look at it. */
  denied: string | null;
}

export const itemId = (category: string, path: string): string => `it_${createHash("sha256").update(`${category}\0${path}`).digest("hex").slice(0, 8)}`;

interface Found {
  items: StorageItem[];
  /** Why there may be more than this. */
  problem: string | null;
  at: number;
}

interface Kept {
  found: Record<string, Found>;
  leftovers: Leftover[];
  /** Known sizes, by path: measuring a big cache takes a while. */
  sizes: Record<string, { bytes: number; newest: number | null; changed: number; at: number }>;
}

export interface ScanOptions {
  /** Only these kinds. */
  only?: string[];
  /** Measures everything again, such as after cleaning or when the owner asks. */
  fresh?: boolean;
  /** Called after each kind. */
  onFound?: (found: Reclaimable) => void;
}

export interface StorageOptions {
  home: string;
  library: string;
  /** Where the last scan is kept, so it's there after a restart. */
  file: string;
  walker: Walker;
  run(command: string[], options: { timeoutMs: number; background: boolean }): Promise<Ran>;
  /** Everything that says whose something is. Looked at for every scan. */
  surroundings(): Promise<Surroundings>;
  /** Asked before each kind. True stops the scan there, such as when memory is short or the owner is busy. */
  busy?: () => boolean;
  now?: () => number;
}

export class Storage {
  private kept: Kept;
  private running: { all: boolean; done: Promise<{ stopped: boolean }> } | null = null;

  constructor(private options: StorageOptions) {
    this.kept = load(options.file);
  }

  /** What the last scan found, in the order of the list. Kinds with nothing in them are left out. */
  reclaimable(): Reclaimable[] {
    return CATEGORIES.flatMap((category) => this.shown(category) ?? []);
  }

  items = (category: string): StorageItem[] | null => this.kept.found[category]?.items ?? null;

  /** What uninstalled apps left. "low" ones are guesses, and never offered. */
  leftovers = (): Leftover[] => this.kept.leftovers;

  /** `stopped`: `busy` ended it early, or its time ran out, so some kinds still have what an earlier scan found. */
  async scan(options: ScanOptions = {}): Promise<{ stopped: boolean }> {
    const { running } = this;
    if (running?.all && !options.only && !options.fresh) return running.done;
    const done = (running?.done.catch(() => {}) ?? Promise.resolve()).then(() => this.work(options));
    const mine = { all: !options.only, done };
    this.running = mine;
    try {
      return await done;
    } finally {
      if (this.running === mine) this.running = null;
    }
  }

  private now = () => (this.options.now ?? Date.now)();

  private shown(category: Category): Reclaimable | null {
    const found = this.kept.found[category.id];
    if (!found || (found.items.length === 0 && !found.problem)) return null;
    const items = [...found.items].sort((a, b) => b.bytes - a.bytes);
    const usable = items.filter(({ denied }) => denied === null);
    // Things that another action takes one by one are listed too, so it can be told which.
    const pick = category.method === "trash" || category.id === "app_leftovers_library" || category.id === "apfs_snapshots";
    const name = (path: string) => tilde(path, this.options.home);
    return {
      id: category.id,
      name: category.name,
      bytes: items.reduce((sum, { bytes }) => sum + bytes, 0),
      items: items.length,
      sample: items.slice(0, 5).map(({ path }) => name(path)),
      how: category.how,
      tier: usable.some(({ tier }) => tier === "T2") || !category.tier ? "T2" : category.tier,
      pick,
      choices: pick ? usable.map(({ id, path, bytes, newest }) => ({ id, path: name(path), bytes, lastUsed: newest })) : [],
      reportOnly: category.reportOnly ?? (usable.length === 0 ? (found.problem ?? items[0]?.denied ?? null) : null),
      scannedAt: found.at,
    };
  }

  private async work({ only, fresh = false, onFound }: ScanOptions): Promise<{ stopped: boolean }> {
    const wanted = CATEGORIES.filter(({ id }) => !only || only.includes(id));
    let stopped = false;
    let lost: string | null = null;
    // First, because what belongs to an uninstalled app isn't counted as a cache again.
    if (wanted.some(({ id }) => id.startsWith("app_leftovers"))) {
      if (this.options.busy?.()) return { stopped: true };
      try {
        const until = Date.now() + LEFTOVERS_MS;
        // Measured anew each time: when it was last used decides whether it is one.
        const measure: Measure = async (path) => {
          const { bytes, newest, partial, denied } = await this.measure(path, until);
          return { bytes, newest, unsure: partial || denied > 0 };
        };
        this.kept.leftovers = await findLeftovers(await this.options.surroundings(), measure, (path) => this.options.walker.list(path));
      } catch (error) {
        // Without knowing which apps are there, everything could look left over.
        this.kept.leftovers = [];
        lost = messageOf(error);
      }
    }
    const end = Date.now() + ALL_MS;
    for (const category of wanted) {
      if (Date.now() >= end || this.options.busy?.()) {
        stopped = true;
        break;
      }
      const look = new Look(this.options, this.kept, category, { fresh, until: Math.min(end, Date.now() + EACH_MS), now: this.now(), measure: (path, until) => this.measure(path, until) });
      if (lost && category.id === "app_leftovers") look.problem = lost;
      await look.run();
      this.kept.found[category.id] = { items: look.items.sort((a, b) => b.bytes - a.bytes).slice(0, MAX_ITEMS), problem: look.problem, at: this.now() };
      const shown = this.shown(category);
      if (shown) onFound?.(shown);
    }
    this.save();
    return { stopped };
  }

  private measure(path: string, until: number) {
    return this.options.walker.measure(path, { skip: skipped(this.options.home), budgetMs: Math.max(0, Math.min(EACH_MS, until - Date.now())) });
  }

  private save() {
    const week = this.now() - 7 * DAY;
    this.kept.sizes = Object.fromEntries(Object.entries(this.kept.sizes).filter(([, { at }]) => at > week));
    mkdirSync(dirname(this.options.file), { recursive: true, mode: 0o700 });
    writeFileSync(`${this.options.file}.new`, JSON.stringify(this.kept), { mode: 0o600 });
    renameSync(`${this.options.file}.new`, this.options.file);
  }
}

function load(file: string): Kept {
  try {
    const { found, leftovers, sizes } = JSON.parse(readFileSync(file, "utf8")) as Kept;
    if (found && sizes && Array.isArray(leftovers)) return { found, leftovers, sizes };
  } catch {
    // Never scanned, or cut off while it was written: the next scan finds everything again.
  }
  return { found: {}, leftovers: [], sizes: {} };
}

/** One kind being looked at. */
class Look {
  items: StorageItem[] = [];
  problem: string | null = null;

  constructor(
    private options: StorageOptions,
    private kept: Kept,
    private category: Category,
    private how: { fresh: boolean; until: number; now: number; measure: (path: string, until: number) => ReturnType<Walker["measure"]> },
  ) {}

  private at = (...parts: string[]) => join(this.options.home, ...parts);

  async run() {
    const { home, library } = this.options;
    const caches = this.at("Library/Caches");
    const xcode = this.at("Library/Developer/Xcode");
    switch (this.category.id) {
      case "pkg_brew":
        return this.add(join(caches, "Homebrew"));
      case "pkg_go_build":
        return this.add(join(caches, "go-build"), this.at("go/pkg/mod"));
      case "pkg_cargo":
        return this.add(this.at(".cargo/registry/cache"), this.at(".cargo/registry/src"), this.at(".cargo/git"), join(caches, "cargo-xwin"));
      case "pkg_bun":
        return this.add(this.at(".bun/install/cache"));
      case "pkg_uv":
        return this.add(this.at(".cache/uv"));
      case "pkg_pip":
        return this.add(join(caches, "pip"), join(caches, "pypoetry"));
      case "pkg_npm":
        return this.add(this.at(".npm/_cacache"));
      case "pkg_pnpm":
        return this.add(this.at("Library/pnpm/store"), this.at(".local/share/pnpm/store"));
      case "pkg_yarn":
        return this.add(join(caches, "Yarn"));
      case "user_caches": {
        const left = new Set(this.offered().flatMap(({ paths }) => paths));
        return this.inside(caches, (name) => !/^(\.|com\.apple\.)/i.test(name) && !OTHERS_CACHES.has(name.toLowerCase()) && !left.has(join(caches, name)));
      }
      case "dev_xcode_derived_data":
        return this.add(join(xcode, "DerivedData"));
      case "dev_xcode_archives":
        return this.inside(join(xcode, "Archives"));
      case "dev_xcode_device_support":
        return this.add(join(xcode, "iOS DeviceSupport"));
      case "dev_sim_unavailable":
        return this.add(this.at("Library/Developer/CoreSimulator"));
      case "app_leftovers":
        return this.left((path) => !path.startsWith(`${library}/`));
      case "app_leftovers_library":
        return this.left((path) => path.startsWith(`${library}/`));
      case "container_prune":
        return this.inside(this.at("Library/Group Containers"), (name) => name.endsWith(".dev.orbstack"));
      case "ml_models":
        for (const folder of [".cache/huggingface/hub", ".ollama/models", ".lmstudio/models"]) await this.inside(this.at(folder));
        return;
      case "trash":
        return this.add(this.at(".Trash"));
      case "old_installers":
        await this.inside(this.at("Downloads"), (name) => INSTALLER.test(name));
        this.items = this.items.filter(({ newest }) => newest !== null && this.how.now - newest > INSTALLER_AGE);
        return;
      case "large_old_files":
        return this.bigFiles();
      case "ios_backups":
        return this.inside(this.at("Library/Application Support/MobileSync/Backup"));
      case "apfs_snapshots": {
        const { stdout } = await this.options.run(["/usr/bin/tmutil", "listlocalsnapshots", "/"], { timeoutMs: 10_000, background: true });
        for (const line of stdout.split("\n")) if (line.trim().startsWith("com.apple.TimeMachine.")) this.push(line.trim(), 0, null);
        return;
      }
      case "mail_attachments":
        // Only that they are there: nothing looks into them.
        for (const name of ["Mail", "Messages"]) if (this.stat(this.at("Library", name))) this.push(this.at("Library", name), 0, null, "The basement never looks in there.");
        return;
      case "system_data": {
        await this.inside(this.at("Library"), (name) => !name.startsWith("."));
        const temp = dirname(tmpdir());
        return this.add(library, ...(/^(\/private)?\/var\/folders\//.test(temp) && home.startsWith("/Users/") ? [temp] : []));
      }
    }
  }

  private stat = (path: string) => {
    try {
      return lstatSync(path);
    } catch {
      return null;
    }
  };

  private offered = () => this.kept.leftovers.filter(({ sure, kind }) => sure !== "low" && kind !== "dev cache");

  private push(path: string, bytes: number, newest: number | null, denied: string | null = null) {
    // Tests of websites need these browsers, and downloading them again takes a while.
    const browsers = this.category.id === "user_caches" && basename(path) === "ms-playwright";
    this.items.push({ id: itemId(this.category.id, path), path, bytes, newest, denied, tier: browsers ? "T2" : (this.category.tier ?? "T2"), gated: browsers || this.category.gated === true });
  }

  private async add(...paths: string[]) {
    for (const path of paths) {
      const stat = this.stat(path);
      if (!stat || sensitive(path)) continue;
      const known = this.kept.sizes[path];
      const age = known ? this.how.now - known.at : Infinity;
      if (!this.how.fresh && known?.changed === stat.mtimeMs && (age < DAY || (known.bytes > GB && age < 7 * DAY))) {
        this.push(path, known.bytes, known.newest);
        continue;
      }
      if (Date.now() >= this.how.until) {
        this.problem = "There was no time to measure all of it.";
        return;
      }
      const { bytes, newest, partial, denied } = await this.how.measure(path, this.how.until);
      if (denied > 0 && bytes === 0) this.push(path, 0, null, NEEDS_ACCESS);
      // An empty folder is nothing to clean.
      else if (bytes > 0) this.push(path, bytes, newest);
      if (partial) this.problem = "There was no time to measure all of it.";
      else if (denied === 0) this.kept.sizes[path] = { bytes, newest, changed: stat.mtimeMs, at: this.how.now };
    }
  }

  /** Everything in a folder, each by itself. */
  private async inside(folder: string, wanted: (name: string) => boolean = (name) => !name.startsWith(".")) {
    if (!this.stat(folder)) return;
    // In the walker, because macOS may wait there for the answer to a question nobody sees.
    const entries = await this.options.walker.list(folder);
    if (!entries) this.problem = NEEDS_ACCESS;
    else await this.add(...entries.filter(({ name }) => wanted(name)).map(({ name }) => join(folder, name)));
  }

  private async left(wanted: (path: string) => boolean) {
    for (const leftover of this.offered()) {
      leftover.paths.forEach((path, index) => {
        // Settings are small and only a sign that the app was there.
        if (wanted(path) && !path.endsWith(".plist") && leftover.sizes[index]! > 0) this.push(path, leftover.sizes[index]!, leftover.newest);
      });
    }
  }

  private async bigFiles() {
    const { home } = this.options;
    const query = `kMDItemFSSize > ${GB} && kMDItemFSContentChangeDate < $time.today(-${OLD_FILE_DAYS})`;
    const { exitCode, stdout } = await this.options.run(["/usr/bin/mdfind", "-onlyin", home, query], { timeoutMs: 15_000, background: true });
    if (exitCode !== 0) return void (this.problem = "Spotlight didn't answer in time. macOS may be asking for permission.");
    const paths = stdout.split("\n").filter((path) => path.startsWith(`${home}/`) && !/\/(\.t3|\.Trash|node_modules|target)\//.test(path) && !path.startsWith(`${home}/Library/`) && !sensitive(path));
    for (const path of paths.slice(0, 100)) {
      const stat = this.stat(path);
      if (stat?.isFile()) this.push(path, stat.blocks * 512, stat.mtimeMs);
    }
  }
}

