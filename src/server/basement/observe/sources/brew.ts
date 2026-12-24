// What Homebrew installed.
import { existsSync } from "node:fs";
import { z } from "zod";
import type { Item } from "../../store.ts";
import { every, type Source } from "../inventory.ts";
import { ask, Unavailable } from "../run.ts";
import { type Row, row } from "./hardware.ts";

export type Package = Item & {
  kind: "formula" | "cask";
  name: string;
  versions: string[];
  /** The version there is now, when it's a newer one. */
  latest: string | null;
};

const ROOTS = ["/opt/homebrew", "/usr/local"];
const installed = z.object({
  formulae: z.array(z.object({ name: z.string(), installed: z.array(z.object({ version: z.string() })) })),
  casks: z.array(z.object({ token: z.string(), installed: z.string().nullish() })),
});
const newer = z.array(z.object({ name: z.string(), current_version: z.string() }));
const outdated = z.object({ formulae: newer, casks: newer });

const parse = <T>(schema: z.ZodType<T>, text: string): T | null => {
  try {
    return schema.parse(JSON.parse(text));
  } catch {
    return null;
  }
};

export function packagesOf(info: string, old: string): Package[] {
  const all = parse(installed, info);
  if (!all) throw new Unavailable("brew said something that can't be read.");
  const latest = parse(outdated, old);
  const packages = [
    ...all.formulae.map(({ name, installed }) => ({ kind: "formula" as const, name, versions: installed.map(({ version }) => version) })),
    ...all.casks.map(({ token, installed }) => ({ kind: "cask" as const, name: token, versions: installed ? [installed] : [] })),
  ];
  return packages.map((one) => ({ key: `${one.kind}:${one.name}`, ...one, latest: latest?.[one.kind === "formula" ? "formulae" : "casks"].find(({ name }) => name === one.name)?.current_version ?? null }));
}

// It would otherwise update itself first, and tell its makers.
const env = { HOMEBREW_NO_AUTO_UPDATE: "1", HOMEBREW_NO_ANALYTICS: "1", HOMEBREW_NO_ENV_HINTS: "1" };

export const brew: Source<Package> = {
  id: "brew",
  part: "drawers",
  every: every.days(1),
  timeout: 95_000,
  watch: ROOTS.flatMap((root) => [`${root}/Cellar`, `${root}/Caskroom`]),
  passing: ["latest"],
  async look({ run }) {
    const command = ROOTS.map((root) => `${root}/bin/brew`).find((path) => existsSync(path));
    if (!command) throw new Unavailable("Homebrew isn't installed.");
    const info = await ask(run, [command, "info", "--json=v2", "--installed"], { timeout: 60_000, env });
    // Needs the internet, and isn't needed for the rest.
    const old = await run([command, "outdated", "--json=v2"], { timeout: 30_000, env });
    return packagesOf(info, old.out);
  },
  tell: (kind, { name, versions }) => `Homebrew ${kind === "added" ? "installed" : kind === "removed" ? "removed" : "updated"} ${name}${kind === "removed" ? "" : ` ${versions.at(-1) ?? ""}`}`,
};

export function brewRows(packages: Package[]): Row[] {
  return (["formula", "cask"] as const).map((kind) => {
    const all = packages.filter((one) => one.kind === kind);
    const old = all.filter(({ latest }) => latest !== null);
    return row(kind === "formula" ? "Formulae" : "Casks", `${all.length} installed, ${old.length} outdated`, { note: old.map(({ name, versions, latest }) => `${name} ${versions.at(-1) ?? ""} → ${latest}`).join(", ") });
  });
}
