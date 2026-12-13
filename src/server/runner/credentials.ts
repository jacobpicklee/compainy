// Places that hold secrets. They stay closed even inside a folder the owner has
// opened to agents with readPaths.
import { realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

/** Folders, relative to the home folder. */
const FOLDERS = [
  ".ssh", ".aws", ".gnupg", ".azure", ".okta", ".kube", ".docker", ".config", ".claude", ".compainy",
  ".fly", ".turso", ".password-store", ".terraform.d", ".orbstack", ".colima", ".lima",
  "Library/Keychains", "Library/Application Support", "Library/Cookies", "Library/Messages",
  "Library/Mail", "Library/Safari", "Library/Preferences", ".zsh_sessions", ".bash_sessions",
  // Browsers keep compAIny's access key, besides everything else. The whole of
  // ~/Library is closed anyway; this stops readPaths from opening these parts.
  "Library/Containers", "Library/Group Containers", "Library/WebKit", "Library/HTTPStorages",
  "Library/Saved Application State", "Library/Caches/Google", "Library/Caches/Chromium", "Library/Caches/Arc",
  "Library/Caches/company.thebrowser.Browser", "Library/Caches/BraveSoftware", "Library/Caches/Microsoft Edge",
  "Library/Caches/Firefox", "Library/Caches/Mozilla", "Library/Caches/com.apple.Safari",
];

/** File names, wherever they are. `*` matches anything but a slash. */
export const CREDENTIAL_FILES = [
  ".netrc", ".npmrc", ".yarnrc.yml", ".pypirc", ".pgpass", ".my.cnf", ".git-credentials", ".vault-token",
  ".terraformrc", ".claude.json", ".credentials.json", "credentials", "credentials.toml", "credentials.json",
  "credentials.tfrc.json", ".*_history", ".viminfo", "*.keychain-db", "*.keychain", "id_rsa", "id_dsa",
  "id_ecdsa", "id_ed25519",
  // A browser profile that is somewhere unusual, e.g. made by a test tool.
  "Local Storage",
];

const FILE_MATCHERS = CREDENTIAL_FILES.map((name) => new Bun.Glob(name.toLowerCase()));

export function credentialFolders(home: string): string[] {
  return [...FOLDERS.map((name) => join(home, name)), dataFolder()];
}

/** Where compAIny keeps its key, its database and every company's worktrees. */
export function dataFolder(): string {
  const path = resolve(process.env.COMPAINY_HOME || join(homedir(), ".compainy"));
  try {
    return realpathSync(path);
  } catch {
    return path;
  }
}

/** True for a path that must not be read. `path` has no links left in it. */
export function isCredential(home: string, path: string): boolean {
  const lower = path.toLowerCase();
  if (credentialFolders(home).some((folder) => contains(folder.toLowerCase(), lower))) return true;
  return lower.split(sep).some((name) => FILE_MATCHERS.some((matcher) => matcher.match(name)));
}

/** The same rules as patterns for the sandbox, for one folder that is open to reading. */
export function credentialPatterns(folder: string): string[] {
  return CREDENTIAL_FILES.flatMap((name) => [join(folder, name), join(folder, "**", name)]);
}

export function contains(folder: string, path: string): boolean {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`));
}
