// The kinds of space that could be freed, where each is, and how it's freed. The list is code:
// no setting can add a folder to it.
import { join } from "node:path";
import { withinFold } from "../ops/files.ts";

export interface Category {
  id: string;
  name: string;
  /** Null: only shown. */
  tier: "T1" | "T2" | null;
  /** What cleaning does, for the owner. */
  how: string;
  /**
   * `contents`: what is in the folder is deleted; the folder stays. `tool`: the tool's own command,
   * or `contents` when the tool is gone. `trash`: each thing has to be chosen, and goes to the Trash.
   */
  method: "contents" | "tool" | "trash" | null;
  /** A build may be using it, so it isn't cleaned while a protected one runs. */
  gated?: true;
  /** Why it's only shown. */
  reportOnly?: string;
}

const CACHE = "Deletes it. It comes back when it's needed.";
const TRASH = "Moves the ones you pick to the Trash.";
const build = (id: string, name: string, how: string): Category => ({ id, name, tier: "T2", method: "tool", gated: true, how });

export const CATEGORIES: Category[] = [
  { id: "pkg_brew", name: "Homebrew's cache", tier: "T1", method: "tool", how: "Runs brew cleanup, which also removes old versions of what Homebrew installed." },
  build("pkg_go_build", "Go's build and module caches", "Runs go clean. Go builds and downloads it again."),
  { id: "pkg_cargo", name: "Cargo's caches", tier: "T2", method: "contents", gated: true, how: "Deletes them. Cargo downloads them again." },
  build("pkg_bun", "Bun's cache", "Runs bun pm cache rm. Bun downloads it again."),
  build("pkg_uv", "uv's cache", "Runs uv cache prune, which keeps what is in use."),
  build("pkg_pip", "pip's and Poetry's caches", "Runs pip cache purge, and deletes Poetry's. They are downloaded again."),
  build("pkg_npm", "npm's cache", "Runs npm cache clean. npm downloads it again."),
  build("pkg_pnpm", "pnpm's store", "Runs pnpm store prune, which keeps what is in use."),
  build("pkg_yarn", "Yarn's cache", "Runs yarn cache clean. Yarn downloads it again."),
  { id: "user_caches", name: "Caches of apps", tier: "T1", method: "contents", how: CACHE },
  { id: "dev_xcode_derived_data", name: "Xcode's build folder (DerivedData)", tier: "T1", method: "contents", how: CACHE },
  { id: "dev_xcode_archives", name: "Xcode's archives", tier: "T2", method: "trash", how: TRASH },
  { id: "dev_xcode_device_support", name: "Xcode's files for iPhones and iPads", tier: "T1", method: "contents", how: CACHE },
  { id: "dev_sim_unavailable", name: "Simulators that don't work any more", tier: "T1", method: "tool", how: "Runs simctl delete unavailable." },
  { id: "app_leftovers", name: "Left behind by apps that are gone", tier: "T2", method: "trash", how: TRASH },
  { id: "app_leftovers_library", name: "Left behind in /Library", tier: null, method: null, how: "Goes into root's cage, with the admin password.", reportOnly: "It's outside your home folder, so it needs the admin password. Ask for it to be put into the cage." },
  { id: "container_prune", name: "OrbStack's data", tier: null, method: null, how: "Clean it up in OrbStack.", reportOnly: "Images and volumes can't be told apart from here. Use OrbStack or docker system prune." },
  { id: "ml_models", name: "Models for machine learning", tier: "T2", method: "trash", how: TRASH },
  { id: "trash", name: "The Trash", tier: null, method: null, how: "Empty it in the Finder.", reportOnly: "Emptying the Trash can't be undone, so it stays yours to do, in the Finder." },
  { id: "old_installers", name: "Old installers in Downloads", tier: "T2", method: "trash", how: TRASH },
  { id: "large_old_files", name: "Big files not changed for months", tier: "T2", method: "trash", how: TRASH },
  { id: "ios_backups", name: "Backups of iPhones and iPads", tier: "T2", method: "trash", how: TRASH },
  { id: "apfs_snapshots", name: "Local Time Machine snapshots", tier: null, method: null, how: "Each is deleted with the admin password.", reportOnly: "Deleting one needs the admin password. macOS also deletes them by itself when space runs short." },
  { id: "mail_attachments", name: "Mail and Messages", tier: null, method: null, how: "Remove attachments in Mail and Messages.", reportOnly: "The basement never looks into your mail and messages, so not even their size is known." },
  { id: "system_data", name: "What else takes space", tier: null, method: null, how: "Nothing to clean here.", reportOnly: "Shown to explain where the space is. Parts of it are counted in the other kinds too." },
];

export const categoryOf = (id: string): Category | null => CATEGORIES.find((category) => category.id === id) ?? null;

/** The only folders each kind may ever touch something in. Everything else is refused, whatever a scan said. */
export function rootsOf(id: string, home: string): string[] {
  const at = (...paths: string[]) => paths.map((path) => join(home, path));
  switch (id) {
    case "pkg_brew":
    case "pkg_pip":
    case "pkg_yarn":
    case "user_caches":
      return at("Library/Caches");
    case "pkg_go_build":
      return at("Library/Caches/go-build", "go/pkg/mod");
    case "pkg_cargo":
      return at(".cargo/registry", ".cargo/git", "Library/Caches/cargo-xwin");
    case "pkg_bun":
      return at(".bun/install/cache");
    case "pkg_uv":
      return at(".cache/uv");
    case "pkg_npm":
      return at(".npm");
    case "pkg_pnpm":
      return at("Library/pnpm", ".local/share/pnpm/store");
    case "dev_xcode_derived_data":
      return at("Library/Developer/Xcode/DerivedData");
    case "dev_xcode_archives":
      return at("Library/Developer/Xcode/Archives");
    case "dev_xcode_device_support":
      return at("Library/Developer/Xcode/iOS DeviceSupport");
    case "dev_sim_unavailable":
      return at("Library/Developer/CoreSimulator");
    case "app_leftovers":
      return [
        ...at(...["Application Support", "Caches", "Containers", "Group Containers", "Preferences", "Saved Application State", "HTTPStorages", "WebKit", "Logs"].map((name) => `Library/${name}`), "Applications"),
        // The only place outside the home folder: games put their files there.
        "/Users/Shared",
      ];
    case "ml_models":
      return at(".cache/huggingface/hub", ".ollama/models", ".lmstudio/models");
    case "old_installers":
      return at("Downloads");
    case "large_old_files":
      return [home];
    case "ios_backups":
      return at("Library/Application Support/MobileSync/Backup");
  }
  return [];
}

/** What no kind may touch, even inside its own folders: projects and what they are built from. */
export const isOffLimits = (path: string, home: string): boolean =>
  [".t3", ".compainy", ".local/bin", ".Trash", "Library/Keychains"].some((name) => withinFold(path, join(home, name))) ||
  path.toLowerCase().split("/").some((part) => part === "node_modules" || part === "target");
