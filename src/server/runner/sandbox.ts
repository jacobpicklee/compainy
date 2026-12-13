// What the agent's commands may reach. macOS enforces it for the command and
// everything the command starts.
import type { Options } from "@anthropic-ai/claude-agent-sdk";
import { existsSync, readFileSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join, resolve } from "node:path";
import { contains, credentialFolders, credentialPatterns, dataFolder } from "./credentials.ts";
import { claudeConfigDir } from "./environment.ts";
import type { TurnFolder } from "./turn-folder.ts";

type Sandbox = NonNullable<Options["sandbox"]>;

/** Language tools people install in their home folder. They hold no credentials. */
const TOOLCHAINS = [
  ".bun/bin", ".nvm", ".volta", ".fnm", ".asdf", ".pyenv", ".rbenv", ".rustup", ".cargo/bin",
  ".deno/bin", ".sdkman/candidates", ".local/bin", ".local/share/mise", ".local/share/fnm",
  ".local/share/uv", ".local/share/pnpm", "Library/pnpm", "go/bin",
];

export function sandboxFor(
  request: { cwd: string; allowedDomains: string[]; readPaths: string[]; writePaths: string[] },
  folder: Pick<TurnFolder, "cache" | "temp" | "guard">,
  home = homedir(),
): Sandbox {
  const cwd = realpathSync(request.cwd);
  const git = gitFolder(cwd);
  const claude = claudeConfigDir();
  const read = [...request.readPaths, ...request.writePaths].map((path) => realOrNull(path) ?? path);
  const write = request.writePaths.map((path) => realOrNull(path) ?? path);
  return {
    enabled: true,
    failIfUnavailable: true,
    allowUnsandboxedCommands: false,
    autoAllowBashIfSandboxed: true,
    excludedCommands: [],
    network: {
      allowedDomains: request.allowedDomains,
      strictAllowlist: true,
      // This would open every server on this Mac to commands. localhost.ts opens only
      // what they may reach, so a dev server still works.
      allowLocalBinding: false,
      allowAllUnixSockets: false,
    },
    filesystem: {
      // Close all of the owner's files and open only what is needed. A list of
      // credential files to close would always miss one.
      denyRead: [
        home, dataFolder(), claude, "/Users", "/Volumes", "/private/tmp", "/private/var/folders",
        // Claude Code opens these again unless they are named.
        ...["shell-snapshots", "session-env", "skills", "plugins", "rules", "agents", "commands", "CLAUDE.md"]
          .map((name) => join(claude, name)),
        join(home, ".gitconfig"), join(home, ".config/git"),
        "/Library/Keychains",
        // Holds the token of Tailscale's local API, which could put a port on the network.
        "/Library/Tailscale",
        // These win over the paths opened below, because they are more exact.
        ...credentialFolders(home), ...read.flatMap(credentialPatterns),
      ],
      allowRead: [
        cwd, folder.cache, folder.temp, ...(git ? [git] : []), ...read,
        ...TOOLCHAINS.map((name) => join(home, name)).filter((path) => existsSync(path)),
      ],
      allowWrite: [folder.cache, ...write],
      // The server runs git here, unsandboxed. A command that could change git's
      // settings or hooks could make the server run anything.
      denyWrite: [
        join(cwd, ".git"), join(cwd, "**/.git"), join(cwd, "**/.git/**"), ...(git ? [git] : []),
        folder.guard, "/private/tmp/claude", "/tmp/claude",
      ],
    },
  };
}

/** Why an extra path can't be opened to agents, or null when they are all fine. */
export function extraPathProblem(
  request: { cwd: string; readPaths: string[]; writePaths: string[] },
  path = process.env.PATH ?? "",
  home = homedir(),
): string | null {
  for (const extra of [...request.readPaths, ...request.writePaths]) {
    const real = realOrNull(extra) ?? extra;
    if (!isAbsolute(extra)) return `Extra folders need a full path, but the company settings have "${extra}".`;
    if (contains(real, home) || contains(real, request.cwd)) {
      return `"${extra}" can't be opened to agents, because it holds your whole home folder or their own working folders. Pick a folder inside it in the company settings.`;
    }
    if (contains(real, "/private/tmp")) {
      return `"${extra}" can't be opened to agents, because every agent's temporary files are in it. Pick a folder inside it in the company settings.`;
    }
    if (credentialFolders(home).some((folder) => contains(folder, real) || (contains(real, folder) && existsSync(folder)))) {
      return `"${extra}" can't be opened to agents, because it may hold credentials. Remove it in the company settings.`;
    }
  }
  for (const extra of request.writePaths) {
    const real = realOrNull(extra) ?? extra;
    // A program put here would later run outside the sandbox.
    const program = path.split(":").filter(Boolean).map((folder) => realOrNull(folder) ?? folder)
      .find((folder) => contains(real, folder) || contains(folder, real));
    if (program) return `Agents can't be allowed to write to "${extra}", because your Mac runs programs from ${program}. Pick a narrower folder in the company settings.`;
  }
  return null;
}

/** The repo's shared .git folder, which a worktree only points to. */
export function gitFolder(cwd: string): string | null {
  try {
    const pointer = /^gitdir: (.+)$/m.exec(readFileSync(join(cwd, ".git"), "utf8"))?.[1];
    if (!pointer) return null;
    const own = resolve(cwd, pointer.trim());
    const common = readFileSync(join(own, "commondir"), "utf8").trim();
    return realpathSync(isAbsolute(common) ? common : join(own, common));
  } catch {
    const plain = join(cwd, ".git");
    return existsSync(plain) && dirname(plain) === cwd ? realOrNull(plain) : null;
  }
}

function realOrNull(path: string): string | null {
  try {
    return realpathSync(path);
  } catch {
    return null;
  }
}

/** Null when the sandbox works, otherwise why not. */
export function sandboxProblem(): string | null {
  if (process.platform !== "darwin") return "Agents can only run commands on macOS for now, because that is the only sandbox compAIny has been tested with.";
  const run = Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)", "/usr/bin/true"], {
    stdout: "ignore", stderr: "pipe",
  });
  if (run.exitCode === 0) return null;
  return "The macOS sandbox can't start, so the agent was not allowed to run commands. If compAIny was itself started inside a sandbox, start it from a normal terminal instead.";
}
