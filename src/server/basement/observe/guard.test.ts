import { afterEach, beforeEach, expect, test } from "bun:test";
import { cpSync, mkdirSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { tempFolder } from "../../engine/testing.ts";
import type { Kept } from "../store.ts";
import { Guard, type Target } from "./guard.ts";
import { Sweep } from "./processes.ts";
import { type Fake, FakeTable } from "./testing.ts";

const UID = 501, SELF = 100;
let home: string, data: string, table: FakeTable, sweep: Sweep, guard: Guard, kept: Kept[];
let listeners: { port: number; path: string | null; pid: number | null }[], jobs: { label: string; pid: number | null }[], served: number[];
let at = 0;

beforeEach(() => {
  home = tempFolder();
  data = join(home, ".compainy");
  for (const folder of [".compainy", ".t3/projects/kitty", ".t3/projects/tool", ".t3/worktrees/kitty/a", "Library/LaunchAgents", ".local/bin"]) mkdirSync(join(home, folder), { recursive: true });
  [kept, listeners, jobs, served] = [[], [], [], []];
  table = new FakeTable({ pid: SELF, path: "/opt/bun", cwd: "/", command: "bun" });
  open();
});
afterEach(() => rmSync(home, { recursive: true }));

function open() {
  sweep = new Sweep(table);
  guard = new Guard({
    table,
    uid: UID,
    self: SELF,
    place: () => ({ home, data, companies: [{ id: "c1", name: "Kitty", repoPath: join(home, ".t3/projects/kitty") }], listeners, jobs }),
    kept: { all: () => kept, add: (one) => void kept.push(one), remove: (id) => kept.length !== (kept = kept.filter((one) => one.id !== id)).length },
    bundleId: (app) => (app.includes("Spotify") ? "com.spotify.client" : app.includes("Term") ? "com.term" : null),
    served: async () => served,
  });
}
const file = (path: string, text: string) => {
  mkdirSync(dirname(join(home, path)), { recursive: true });
  writeFileSync(join(home, path), text);
  return join(home, path);
};
const agent = (label: string, ...args: string[]) =>
  file(`Library/LaunchAgents/${label}.plist`, `<?xml version="1.0"?><plist version="1.0"><dict><key>Label</key><string>${label}</string><key>ProgramArguments</key><array>${args.map((arg) => `<string>${arg}</string>`).join("")}</array></dict></plist>`);

/** Another minute passes, so everything is looked at. */
function look(...processes: Fake[]) {
  table.add(...processes);
  at += 60_000;
  sweep.look({ wall: at, steady: at }, 60_000);
  guard.look(sweep.all(), at);
}
async function ready(...processes: Fake[]) {
  await guard.refresh();
  look(...processes);
}
const why = (target: Target | number) => guard.protects(typeof target === "number" ? { kind: "process", pid: target } : target)?.code ?? null;
const path = (name: string) => why({ kind: "path", path: name.startsWith("/") ? name : join(home, name) });
const named = (id: string) => guard.entries().find((entry) => entry.id === id);

test("before the first look is done, everything is protected", async () => {
  table.add({ pid: 5, path: "/opt/x" });
  expect(why(5)).toBe("always");
  await guard.refresh();
  expect(path("/opt/x")).toBe("always");
  look();
  expect(why(5)).toBeNull();
  expect(path("/opt/x")).toBeNull();
});

test("what runs from a project is protected, with what it started and what started that", async () => {
  await ready(
    { pid: 10, path: "/Applications/Term.app/Contents/MacOS/Term" },
    { pid: 11, parent: 10, path: "/bin/zsh", cwd: "/" },
    { pid: 12, parent: 11, path: "/opt/claude", cwd: join(home, ".t3/worktrees/kitty/a") },
    { pid: 13, parent: 12, path: "/opt/cargo", cwd: "/" },
    { pid: 14, parent: 10, path: "/bin/zsh", cwd: home },
    { pid: 15, path: "/opt/other", cwd: join(home, "Documents") },
    { pid: 16, path: "/opt/python3", cwd: "/", args: ["python3", "-u", join(home, ".t3/projects/tool/serve.py")] },
  );
  expect([10, 11, 12, 13, 14, 15, 16].map(why)).toEqual(["ancestor", "ancestor", "running_from_project", "descendant", null, null, "running_from_project"]);
  expect(guard.protects({ kind: "process", pid: 13 })).toMatchObject({ reason: "Started by claude, which is protected", guardedId: "floor:c1" });
  expect(named("floor:c1")).toMatchObject({ to: "floor", companyId: "c1", name: "Kitty" });
  // Quitting the app would end all of it, so it's protected by its id as well.
  expect(why({ kind: "app", bundleId: "com.TERM" })).toBe("ancestor");
  // The program is only a tool: it may not be removed, but others who run it aren't protected.
  expect(path("/opt/cargo")).toBe("toolchain");
  look({ pid: 17, path: "/opt/cargo", cwd: "/" });
  expect(why(17)).toBeNull();
});

test("a process stays protected when its parent ends, but not another with its number", async () => {
  await ready({ pid: 20, path: "/opt/a", cwd: join(home, ".t3/projects/tool") }, { pid: 21, parent: 20, path: "/opt/b", cwd: "/" });
  table.end(20);
  look();
  expect(why(21)).toBe("descendant");
  look({ pid: 21, startedAt: 9, path: "/opt/c", cwd: "/" });
  expect(why(21)).toBeNull();
  // Asked about the one that's gone: there's nothing to protect, and nothing to act on.
  expect(why({ kind: "process", pid: 21, startedAt: 21_000 })).toBeNull();
});

test("a process that is newer than the last look is asked about directly", async () => {
  await ready({ pid: 30, path: "/opt/a", cwd: join(home, ".t3/projects/tool") });
  table.add({ pid: 31, parent: 30, path: "/opt/b", cwd: "/" }, { pid: 32, parent: 31, path: "/opt/b", cwd: "/" }, { pid: 33, path: "/opt/b", cwd: data }, { pid: 34, path: "/opt/b", cwd: "/" }, { pid: 35, parent: SELF, path: "/opt/b", cwd: "/" });
  expect([31, 32, 33, 34, 35].map(why)).toEqual(["descendant", "descendant", "t3_tree", null, "descendant"]);
});

test("macOS's essentials and compAIny itself", async () => {
  await ready({ pid: 40, uid: 88, command: "WindowServer", used: "denied" }, { pid: 41, command: "Finder", path: "/System/Library/CoreServices/Finder.app/Contents/MacOS/Finder" }, { pid: 42, command: "Finder", path: "/opt/Finder" });
  expect([1, 40, 41, 42, SELF].map(why)).toEqual(["always", "always", "always", null, "always"]);
  expect(why({ kind: "app", bundleId: "com.apple.finder" })).toBe("always");
  expect(guard.protects({ kind: "process", pid: SELF })!.reason).toBe("compAIny itself");
});

test("folders: in one, around one, by another spelling and through a link", async () => {
  symlinkSync(join(home, ".t3"), join(home, "link"));
  await ready();
  expect([".t3/projects/kitty/src/x", ".T3/Projects", "link/projects/tool", ".compainy/compainy.db", ".t3x", "Documents"].map(path)).toEqual(["t3_tree", "t3_tree", "t3_tree", "t3_tree", null, null]);
  expect(guard.protects({ kind: "path", path: home })!.reason).toStartWith("Has something protected in it: ");
  expect(path("/")).toBe("always");
});

test("programs installed from a project, by link or as a copy of its build", async () => {
  file(".t3/projects/tool/Cargo.toml", '[package]\nname = "tool"\n[[bin]]\nname = "helper"\n');
  cpSync(file(".t3/projects/tool/target/release/tool", "binary"), join(home, ".local/bin/tool"));
  file(".local/bin/helper", "something else");
  file(".local/bin/unrelated", "x");
  symlinkSync(file(".t3/projects/kitty/run.sh", ""), join(home, ".local/bin/run"));
  await ready({ pid: 50, path: join(home, ".local/bin/tool"), cwd: "/" });
  expect([".local/bin/tool", ".local/bin/helper", ".local/bin/unrelated"].map(path)).toEqual(["installed_build", null, null]);
  expect(guard.protects({ kind: "path", path: join(home, ".local/bin/run") })).not.toBeNull();
  expect(why(50)).toBe("installed_build");
  expect(named("build:tool")).toMatchObject({ to: "service", why: "Installed from a build of the tool project" });

  // Only its name says so, which the owner has to confirm.
  const [suggestion] = guard.suggested();
  expect(suggestion).toMatchObject({ name: "helper" });
  expect(guard.add({ confirm: suggestion!.id })).toMatchObject({ name: "helper", manual: true });
  expect(path(".local/bin/helper")).toBe("manual");
  expect(guard.suggested()).toEqual([]);
});

test("launch agents that name a protected folder, or run a script that does", async () => {
  const script = file("scripts/start.sh", '#!/bin/sh\ncd "$HOME/.t3/projects/tool" && exec bun start\n');
  agent("com.compainy.server", "/bin/sh", join(data, "start.sh"));
  agent("local.script", "/bin/bash", script);
  agent("local.flag", "/usr/bin/env", "bun", `--config=${home}/.t3/projects/kitty/config`);
  agent("local.free", "/bin/sh", file("scripts/free.sh", "echo ~/Documents"));
  jobs = [{ label: "local.script", pid: 60 }, { label: "local.free", pid: 61 }];
  await ready({ pid: 60, path: "/bin/bash", cwd: "/" }, { pid: 61, path: "/bin/bash", cwd: "/" });
  look();
  const label = (label: string) => guard.protects({ kind: "startup", label })?.guardedId ?? null;
  expect(["com.compainy.server", "local.script", "local.flag", "local.free"].map(label)).toEqual(["compainy", "startup:local.script", "startup:local.flag", null]);
  expect([60, 61].map(why)).toEqual(["installed_build", null]);
  expect(path("Library/LaunchAgents/local.script.plist")).toBe("installed_build");
  expect(path("/bin/bash")).toBeNull();
});

test("what a protected program is connected to is protected, but not who connects to it", async () => {
  listeners = [{ port: 5432, path: "/opt/postgres", pid: 71 }, { port: 3000, path: "/opt/node", pid: 70 }];
  const project = join(home, ".t3/projects/tool");
  await ready(
    { pid: 70, path: "/opt/node", cwd: project, sockets: [{ kind: "connected", port: 50_000, to: 5432, near: true }, { kind: "unix", path: "", peer: "/tmp/docker.sock" }, { kind: "unix", path: "", peer: "/var/run/mDNSResponder" }] },
    { pid: 71, path: "/opt/postgres", cwd: "/" },
    { pid: 72, path: "/opt/docker", cwd: "/", sockets: [{ kind: "unix", path: "/tmp/docker.sock", peer: "" }] },
    { pid: 73, path: "/opt/browser", cwd: "/", sockets: [{ kind: "connected", port: 50_001, to: 3000, near: true }] },
  );
  expect([71, 72, 73].map(why)).toEqual(["runtime_dependency", "runtime_dependency", null]);
  expect(named("needs:/opt/postgres")).toMatchObject({ to: "process", why: "node is connected to it, and protected" });
});

test("Tailscale, while it brings the owner to something protected", async () => {
  listeners = [{ port: 4600, path: "/opt/bun", pid: SELF }];
  const tailscale = { pid: 80, uid: 0, command: "io.tailscale.ipn", path: "/Library/SystemExtensions/io.tailscale.ipn", used: "denied" as const };
  await ready(tailscale);
  expect(why(80)).toBeNull();
  served = [4600];
  await ready();
  expect(why(80)).toBe("runtime_dependency");
  expect(named("needs:tailscale")).toMatchObject({ to: "service", name: "Tailscale" });
});

test("MCP servers are suggested, without reading their secrets", async () => {
  const program = file("tools/server", "");
  file(".t3/projects/kitty/.mcp.json", JSON.stringify({ mcpServers: { db: { command: program, env: { TOKEN: "hunter2" } }, web: { url: "http://localhost:9100/mcp" }, npm: { command: "npx", args: ["thing"] } } }));
  listeners = [{ port: 9100, path: "/Applications/Spotify.app/Contents/MacOS/Spotify", pid: null }];
  await ready();
  expect(guard.suggested().map(({ name }) => name).sort()).toEqual(["Spotify", "server"]);
  expect(JSON.stringify(guard)).not.toContain("hunter2");
  expect(path("tools/server")).toBeNull();
});

test("the owner adds and takes away their own, and only those", async () => {
  await ready({ pid: 90, path: "/Applications/Spotify.app/Contents/MacOS/Spotify" }, { pid: 91, path: join(home, "bin/mine"), cwd: "/" });
  expect([90, 91].map(why)).toEqual([null, null]);
  const { id } = guard.add({ add: { name: "Spotify", bundleId: "com.spotify.client" } });
  guard.add({ add: { name: "My tools", path: "~/bin" } });
  guard.add({ add: { name: "Job", label: "com.job" } });
  look();
  expect([90, 91].map(why)).toEqual(["manual", "manual"]);
  expect(why({ kind: "app", bundleId: "com.Spotify.client" })).toBe("manual");
  expect(why({ kind: "startup", label: "com.job" })).toBe("manual");
  // They're still there after a restart.
  open();
  await ready();
  expect(why(90)).toBe("manual");
  guard.remove(id);
  look();
  expect(why(90)).toBeNull();
  expect(() => guard.remove("compainy")).toThrow("worked this one out itself");
  expect(() => guard.remove("nothing")).toThrow("isn't in the protected set");
  expect(() => guard.add({ add: { name: "x", path: "relative" } })).toThrow("whole path");
  expect(() => guard.add({ add: { name: "x" } })).toThrow("one thing");
  expect(() => guard.add({ confirm: "nothing" })).toThrow("isn't there any more");
});
