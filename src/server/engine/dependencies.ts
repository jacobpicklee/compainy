// Known vulnerabilities in the packages a card adds. osv-scanner compares lockfiles with a
// public database that it downloads whole, so nothing about the project leaves this Mac.
import { mkdir, mkdtemp, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { messageOf } from "../errors.ts";
import type { Repo } from "../git.ts";
import { cap } from "./prompts.ts";

/** The names osv-scanner knows a lockfile by. */
const LOCKFILES = new Set([
  "package-lock.json", "npm-shrinkwrap.json", "yarn.lock", "pnpm-lock.yaml", "bun.lock", "Cargo.lock", "go.mod",
  "Gemfile.lock", "composer.lock", "requirements.txt", "poetry.lock", "uv.lock", "pdm.lock", "pylock.toml", "Pipfile.lock",
  "pubspec.lock", "mix.lock", "gradle.lockfile", "buildscript-gradle.lockfile", "packages.lock.json", "conan.lock",
  "Package.resolved", "renv.lock", "stack.yaml.lock", "cabal.project.freeze",
]);

/** The first scan of a kind of package downloads its database, which can be 200 MB. */
const SCAN_MS = 5 * 60_000;

/** The parts of osv-scanner's report that are used here. */
interface Report {
  results: {
    source: { path: string };
    packages: {
      package: { name: string; version: string; ecosystem: string };
      groups: { ids: string[]; aliases: string[]; max_severity: string }[];
      vulnerabilities: { id: string; summary?: string }[];
    }[];
  }[];
}

/** Whether a file says which versions of packages are used. */
export const isLockfile = (file: string) => LOCKFILES.has(basename(file));

/** What to tell the Code Reviewer about the lockfiles changed between two commits, or null if there are none. */
export async function scanDependencies(repo: Repo, base: string, head: string, database: string, signal: AbortSignal): Promise<string | null> {
  const lockfiles = (await repo.changedFiles(base, head)).filter(isLockfile);
  if (!lockfiles.length) return null;
  const intro = `This card changes ${lockfiles.map((file) => `\`${file}\``).join(", ")}.`;
  // Copies in a folder of their own, so that no settings from the repository can quieten the scanner.
  const folder = await realpath(await mkdtemp(join(tmpdir(), "compainy-scan-")));
  try {
    const copies: string[] = [];
    for (const [side, commit] of [["before", base], ["after", head]] as const) {
      for (const [i, file] of lockfiles.entries()) {
        const text = await repo.fileAt(commit, file);
        if (text === null) continue;
        const copy = join(folder, side, String(i), basename(file));
        await mkdir(join(copy, ".."), { recursive: true });
        await writeFile(copy, text);
        copies.push(copy);
      }
    }
    return `${intro} ${compare(await scan(copies, folder, database, signal), join(folder, "before"))}`;
  } catch (error) {
    return `${intro} The dependencies were not scanned for known vulnerabilities: ${messageOf(error)}`;
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}

async function scan(lockfiles: string[], cwd: string, database: string, signal: AbortSignal): Promise<Report> {
  const program = Bun.which("osv-scanner", { PATH: process.env.PATH });
  if (!program) throw new Error("osv-scanner isn't installed on this Mac.");
  const child = Bun.spawn(
    [
      // Without --no-resolve, it would ask deps.dev about the packages in a requirements.txt.
      program, "scan", "source", "--no-resolve", "--offline-vulnerabilities", "--download-offline-databases",
      "--local-db-path", database, "--format", "json", ...lockfiles.flatMap((file) => ["-L", file]),
    ],
    { cwd, stdin: "ignore", stdout: "pipe", stderr: "pipe", timeout: SCAN_MS, signal },
  );
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited]);
  if (child.signalCode) throw new Error("osv-scanner was stopped, because it took too long.");
  if (code === 128) return { results: [] }; // There isn't a single package in the lockfiles.
  // 1 means that it found something. After any other failure the report looks like one without findings.
  if (code !== 0 && code !== 1) throw new Error(`osv-scanner failed. ${cap(err.trim().split(/\s*\n\s*/).slice(-2).join(" "), 1000)}`);
  return JSON.parse(out) as Report;
}

/** Says which vulnerabilities are only in the lockfiles outside the folder `before`. */
export function compare(report: Report, before: string): string {
  const old = new Set<string>();
  const now = new Map<string, string>();
  for (const { source, packages } of report.results) {
    for (const { package: { name, version, ecosystem }, groups, vulnerabilities } of packages) {
      for (const { ids, aliases, max_severity } of groups) {
        // Without the version: a vulnerability that an update leaves in isn't new.
        const key = `${ecosystem} ${name} ${ids[0]}`;
        if (source.path.startsWith(`${before}/`)) {
          old.add(key);
          continue;
        }
        const summary = vulnerabilities.find(({ id }) => ids.includes(id))?.summary;
        now.set(key, `- ${name} ${version}: ${aliases.join(", ")}${max_severity ? `, severity ${max_severity} of 10` : ""}${summary ? `. ${summary}` : ""}`);
      }
    }
  }
  const added = [...now].filter(([key]) => !old.has(key)).map(([, line]) => line);
  return cap(`Known vulnerabilities it adds: ${added.length}. These files had ${old.size} before.\n\n${added.join("\n")}`.trim(), 20_000);
}
