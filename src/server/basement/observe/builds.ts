// Whether a process is a build. While a protected one builds, build caches have to stay.
import { basename } from "node:path";
import type { ProcessTable } from "./table.ts";

/** A build, whatever they were started with. */
const TOOLS = new Set([
  "cargo", "rustc", "rustdoc", "cargo-clippy", "clippy-driver", "trunk", "wasm-opt", "cc", "c++", "clang", "clang++", "gcc", "g++", "ld", "ld64", "lld", "ld.lld",
  "compile", "link", "cgo", "asm", "swift-build", "swift-frontend", "swiftc", "swift-driver", "xcodebuild", "make", "ninja", "cmake", "tsc", "esbuild",
]);
/** A build only with some of their commands: bun and node also serve. */
const COMMANDS: Record<string, string[]> = {
  go: ["build", "install", "test", "generate", "vet"], bun: ["build", "install", "add", "i"], npm: ["build", "install", "ci", "i"], pnpm: ["build", "install", "i", "add"],
  yarn: ["build", "install", "add"], uv: ["sync", "pip", "build"], pip: ["install"], pip3: ["install"],
};

export function isBuild(table: ProcessTable, { pid, path, command }: { pid: number; path: string | null; command: string }): boolean {
  const name = path ? basename(path) : command;
  if (TOOLS.has(name) || TOOLS.has(command)) return true;
  const builds = COMMANDS[name] ?? COMMANDS[command];
  if (!builds) return false;
  const args = table.args(pid).slice(1, 4);
  return args.some((arg, i) => builds.includes(arg) || (arg === "run" && args[i + 1] === "build"));
}
