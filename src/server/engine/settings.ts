// Checks folders the owner lets agents use beyond their own copy of the repository, and what
// the Janitor may throw away.
import { realpath } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join, normalize, resolve, sep } from "node:path";
import type { CompanySettings } from "../../shared/types.ts";
import { Refusal } from "../errors.ts";
import { expandHome, isIgnored } from "../git.ts";
import { checkRules } from "../leftovers.ts";

const bad = (message: string) => new Refusal(message, 400);
export const contains = (outer: string, inner: string) => inner === outer || inner.startsWith(outer === sep ? sep : outer + sep);

/** Returns the settings with tidied paths, or throws with what's wrong. `home` is compAIny's data folder. */
export async function checkPaths(
  settings: Partial<CompanySettings>,
  repoPath: string,
  home: string,
): Promise<Partial<CompanySettings>> {
  const checked = { ...settings };
  if (settings.readPaths) checked.readPaths = await outside(settings.readPaths, "Read", [homedir(), home]);
  if (settings.writePaths) checked.writePaths = await outside(settings.writePaths, "Write", [homedir(), home, repoPath], [home, repoPath]);
  if (settings.copyPaths) {
    const paths = settings.copyPaths.map((path) => {
      const tidy = normalize(path).replace(/\/+$/, "");
      if (isAbsolute(path) || path.startsWith("~") || tidy === "." || tidy.split(sep).includes("..")) {
        throw bad(`Copy path "${path}" must be a folder inside the repository, such as "target".`);
      }
      if (tidy.split(sep).some((part) => part.toLowerCase() === ".git")) throw bad("Git's own folder can't be a copy path.");
      return tidy;
    });
    checked.copyPaths = [...new Set(paths)];
    for (const path of checked.copyPaths) {
      const outer = checked.copyPaths.find((other) => other !== path && contains(other, path));
      if (outer) throw bad(`Copy path "${path}" is already part of "${outer}".`);
      const real = await realpath(join(repoPath, path)).catch(() => null);
      if (real && real !== join(repoPath, path)) throw bad(`Copy path "${path}" is a symlink, or inside one. Use a real folder.`);
      if (!(await isIgnored(repoPath, path))) {
        throw bad(`Copy path "${path}" isn't ignored by git, so it could end up in commits. Add it to .gitignore first.`);
      }
    }
  }
  if (settings.cleaning) await checkRules(settings.cleaning, repoPath);
  return checked;
}

/** `within`: folders the paths may not contain. `apart`: folders they may not be inside of either. */
async function outside(paths: string[], what: string, within: string[], apart: string[] = []): Promise<string[]> {
  const checked: string[] = [];
  for (const path of paths) {
    const expanded = expandHome(path);
    if (!isAbsolute(expanded)) throw bad(`${what} path "${path}" must be a full path, starting with "/" or "~/".`);
    const tidy = resolve(expanded);
    for (const form of [tidy, await realpath(tidy).catch(() => tidy)]) {
      const exposed = within.find((folder) => contains(form, folder)) ?? apart.find((folder) => contains(folder, form));
      if (exposed) throw bad(`${what} path "${path}" would open up ${exposed}. Pick a smaller folder.`);
    }
    checked.push(tidy);
  }
  return [...new Set(checked)];
}
