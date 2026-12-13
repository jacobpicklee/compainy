// Places that hold secrets. They stay closed even inside a folder the owner has
// opened to agents with readPaths.
import { basename, isAbsolute, join, relative, sep } from "node:path";

/** Folders, relative to the home folder. */
const FOLDERS = [
  ".ssh", ".aws", ".gnupg", ".azure", ".okta", ".kube", ".docker", ".config", ".claude", ".compainy",
  ".fly", ".turso", ".password-store", ".terraform.d", ".orbstack", ".colima", ".lima",
  "Library/Keychains", "Library/Application Support", "Library/Cookies", "Library/Messages",
  "Library/Mail", "Library/Safari", "Library/Preferences", ".zsh_sessions", ".bash_sessions",
];

/** File names, wherever they are. `*` matches anything but a slash. */
export const CREDENTIAL_FILES = [
  ".netrc", ".npmrc", ".yarnrc.yml", ".pypirc", ".pgpass", ".my.cnf", ".git-credentials", ".vault-token",
  ".terraformrc", ".claude.json", ".credentials.json", "credentials", "credentials.toml", "credentials.json",
  "credentials.tfrc.json", ".*_history", ".viminfo", "*.keychain-db", "*.keychain", "id_rsa", "id_dsa",
  "id_ecdsa", "id_ed25519",
];

const FILE_MATCHERS = CREDENTIAL_FILES.map((name) => new Bun.Glob(name));

export function credentialFolders(home: string): string[] {
  return FOLDERS.map((name) => join(home, name));
}

/** True for a path that must not be read. `path` has no links left in it. */
export function isCredential(home: string, path: string): boolean {
  const lower = path.toLowerCase();
  if (credentialFolders(home).some((folder) => contains(folder.toLowerCase(), lower))) return true;
  const name = basename(lower);
  return FILE_MATCHERS.some((matcher) => matcher.match(name));
}

/** The same rules as patterns for the sandbox, for one folder that is open to reading. */
export function credentialPatterns(folder: string): string[] {
  return CREDENTIAL_FILES.flatMap((name) => [join(folder, name), join(folder, "**", name)]);
}

export function contains(folder: string, path: string): boolean {
  const rest = relative(folder, path);
  return rest === "" || (!isAbsolute(rest) && rest !== ".." && !rest.startsWith(`..${sep}`));
}
