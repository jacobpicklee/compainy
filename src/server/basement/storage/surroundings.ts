// What is on this Mac besides the leftovers: everything that could still own one of them.
import { existsSync, readdirSync } from "node:fs";
import { basename, join } from "node:path";
import { exists } from "../ops/files.ts";
import { readJob } from "../ops/startup.ts";
import type { Ran } from "../ops/types.ts";
import type { InstalledApp } from "./apps.ts";
import type { Surroundings } from "./leftovers.ts";

const names = (folder: string): string[] => {
  try {
    return readdirSync(folder);
  } catch {
    return [];
  }
};

type Run = (command: string[], options: { timeoutMs: number; background: boolean }) => Promise<Ran>;

/** Packages of others than Apple that installed apps, and whether those apps are gone. */
async function receipts(run: Run): Promise<Surroundings["receipts"]> {
  const quick = { timeoutMs: 10_000, background: true };
  const ids = (await run(["/usr/sbin/pkgutil", "--pkgs"], quick)).stdout.split("\n").filter((id) => id && !id.startsWith("com.apple."));
  const found = [];
  for (const id of ids.slice(0, 40)) {
    const { stdout } = await run(["/usr/sbin/pkgutil", "--files", id], quick);
    const apps = stdout.split("\n").filter((path) => path.endsWith(".app") && path.split("/").length <= 3);
    // Some packages name their apps from the folder they go into, which is nearly always this one.
    const there = (path: string) => exists(`/${path}`) || exists(join("/Applications", basename(path)));
    if (apps.length > 0) found.push({ id, appsGone: !apps.some(there) });
  }
  return found;
}

export async function surroundings(mac: { home: string; library: string; apps: () => Promise<InstalledApp[]>; running: () => string[]; run: Run; now: () => number }): Promise<Surroundings> {
  const { home, library } = mac;
  const uvTools = join(home, ".local/share/uv/tools");
  const bins = [
    ...["/opt/homebrew/bin", "/opt/homebrew/Cellar", "/opt/homebrew/Caskroom", "/usr/local/bin"],
    ...[".local/bin", ".cargo/bin", ".bun/bin", "go/bin"].map((folder) => join(home, folder)),
    ...names(uvTools).map((tool) => join(uvTools, tool, "bin")),
  ];
  const startup = [join(home, "Library/LaunchAgents"), join(library, "LaunchAgents"), join(library, "LaunchDaemons")];
  return {
    home,
    library,
    shared: ["/Users/Shared"],
    appFolders: [join(home, "Applications"), "/Applications"],
    now: mac.now(),
    apps: await mac.apps(),
    tools: bins.flatMap(names),
    projects: names(join(home, ".t3/projects")),
    receipts: await receipts(mac.run),
    brokenStartup: startup.flatMap((folder) =>
      names(folder)
        .filter((name) => name.endsWith(".plist"))
        .flatMap((name) => {
          const job = readJob(join(folder, name));
          return job?.program.startsWith("/") && !exists(job.program) ? job.label : [];
        }),
    ),
    running: mac.running(),
    xcode: existsSync("/Applications/Xcode.app"),
  };
}
