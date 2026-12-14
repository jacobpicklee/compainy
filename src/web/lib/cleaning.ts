// The list of what the Janitor may throw away.
import type { CleaningRule, Company } from "../../shared/types.ts";
import { api } from "./api.ts";
import { count } from "./text.ts";

/** When something goes, to read after its path. */
export function when({ path, keep, days, overGb }: CleaningRule): string {
  const what = days ? `what hasn't changed for ${count(days, "day")}` : "everything";
  const except = keep ? `${days ? "," : ""} except the newest ${keep === 1 ? "one" : keep}` : "";
  if (overGb === null) return what + except;
  const full = `when ${path.split("/")[0]} is over ${overGb} GB`;
  return days || keep ? `${what}${except}, ${full}` : full;
}

/** Changes the list as the server has it now: it's saved whole, and another window may have added to it. */
export async function changeRules(companyId: string, change: (rules: CleaningRule[]) => CleaningRule[]): Promise<Company> {
  const newest = (await api.companies()).find(({ company }) => company.id === companyId)?.company;
  return api.updateCompany(companyId, { settings: { cleaning: change(newest?.settings.cleaning ?? []) } });
}

export const isSame = (a: CleaningRule, b: CleaningRule) => a.path === b.path && a.keep === b.keep && a.days === b.days && a.overGb === b.overGb;
