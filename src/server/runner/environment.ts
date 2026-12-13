// The environment the agent's process, and every command it runs, gets to see.
import { homedir } from "node:os";
import { join } from "node:path";
import { contains } from "./credentials.ts";
import type { TurnFolder } from "./turn-folder.ts";

/**
 * A list of what may pass, not of what may not: API keys, tokens, base URLs and
 * provider switches stay out without us having to know their names.
 */
const PASSED_ON = [
  "PATH", "HOME", "USER", "LOGNAME", "SHELL", "TERM", "TZ", "LANG", "LC_ALL", "LC_CTYPE",
  // Where the owner's Claude login is, if not in the usual place.
  "CLAUDE_CONFIG_DIR",
];

export function childEnvironment(
  parent: Record<string, string | undefined>,
  folder: Pick<TurnFolder, "root" | "cache" | "guard">,
  openPaths: string[] = [],
): Record<string, string> {
  const env: Record<string, string> = {};
  for (const name of PASSED_ON) {
    const value = parent[name];
    if (value) env[name] = value;
  }
  // Cargo's own home only works if the owner opened its crates to agents. Using them
  // where they are keeps a copied build cache valid.
  const cargoHome = join(homedir(), ".cargo");
  if (!openPaths.some((path) => contains(cargoHome, path))) env.CARGO_HOME = join(folder.cache, "cargo");
  return {
    ...env,
    // Claude Code starts its sandbox through the `env` in there; see localhost.ts.
    PATH: `${folder.guard}:${env.PATH ?? "/usr/bin:/bin:/usr/sbin:/sbin"}`,
    CLAUDE_AGENT_SDK_CLIENT_APP: "compainy",
    CLAUDE_CODE_TMPDIR: folder.root,
    // Nothing of the owner's is loaded besides the login.
    CLAUDE_CODE_DISABLE_CLAUDE_MDS: "1",
    CLAUDE_CODE_DISABLE_AUTO_MEMORY: "1",
    CLAUDE_CODE_DISABLE_GIT_INSTRUCTIONS: "1",
    // A turn ends when the agent is done, not when its dev server exits.
    CLAUDE_CODE_DISABLE_BACKGROUND_TASKS: "1",
    CLAUDE_CODE_DISABLE_CRON: "1",
    // Builds can be slow: 10 minutes unless the agent asks for more, 30 at most.
    BASH_DEFAULT_TIMEOUT_MS: String(10 * 60_000),
    BASH_MAX_TIMEOUT_MS: String(30 * 60_000),
    CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
    ENABLE_TOOL_SEARCH: "false",
    // The home folder is closed to commands, so tools keep their caches and look
    // for their settings in the turn's own folder.
    BUN_INSTALL_CACHE_DIR: join(folder.cache, "bun"),
    NPM_CONFIG_CACHE: join(folder.cache, "npm"),
    NPM_CONFIG_USERCONFIG: join(folder.cache, "npmrc"),
    YARN_CACHE_FOLDER: join(folder.cache, "yarn"),
    COREPACK_HOME: join(folder.cache, "corepack"),
    PIP_CACHE_DIR: join(folder.cache, "pip"),
    UV_CACHE_DIR: join(folder.cache, "uv"),
    GOPATH: join(folder.cache, "go"),
    GOCACHE: join(folder.cache, "go-build"),
    XDG_CACHE_HOME: join(folder.cache, "xdg-cache"),
    XDG_CONFIG_HOME: join(folder.cache, "xdg-config"),
    GIT_CONFIG_GLOBAL: "/dev/null",
    GIT_TERMINAL_PROMPT: "0",
  };
}

export function claudeConfigDir(env: Record<string, string | undefined> = process.env): string {
  return env.CLAUDE_CONFIG_DIR || join(homedir(), ".claude");
}
