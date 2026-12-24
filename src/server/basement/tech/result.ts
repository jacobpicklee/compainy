// What the tools tell the tech: short JSON. Text that comes from the Mac (names of files, programs
// and apps, what they say) is only ever under `untrusted`, and nothing in a result can look like the
// tags with which the server speaks.
import { randomBytes } from "node:crypto";
import { tame } from "../policy/index.ts";
import { MAX_TEXT, PAGE } from "./limits.ts";

const escaped = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Makes everything in a result safe to read: see above. Keys, too, because they could be somebody's words. */
export function tidy(value: unknown, home: string): unknown {
  const homes = new RegExp(`${escaped(home)}(?=$|[^\\w.-])`, "g");
  const walk = (one: unknown, outside: boolean): unknown => {
    if (typeof one === "string") {
      const text = tame(one).replace(homes, "~");
      if (!outside) return text;
      const letters = [...text.replace(/[\n\t]/g, " ")];
      return letters.length > MAX_TEXT ? `${letters.slice(0, MAX_TEXT).join("")}…[+${letters.length - MAX_TEXT}]` : letters.join("");
    }
    if (typeof one === "number") return Number.isInteger(one) ? one : Number(one.toPrecision(4));
    if (Array.isArray(one)) return one.map((item) => walk(item, outside));
    if (one && typeof one === "object") return Object.fromEntries(Object.entries(one).filter(([, item]) => item !== undefined).map(([key, item]) => [tame(key), walk(item, outside || key === "untrusted")]));
    return one;
  };
  return walk(value, false);
}

/** The pages of long lists that were begun in this turn. They're copies, so the second page goes on where the first stopped. */
export class Pages {
  private kept = new Map<string, { tool: string; name: string; rest: unknown[]; size: number }>();

  constructor(private home: string) {}

  /** `list` is cut between two of its items, and the rest waits under `next`. */
  first(tool: string, data: Record<string, unknown>, list?: { name: string; items: unknown[] }, size = PAGE): string {
    if (!list) return JSON.stringify(tidy(data, this.home));
    return this.page(tool, tidy({ ...data, total: list.items.length }, this.home) as object, list.name, tidy(list.items, this.home) as unknown[], size);
  }

  next(tool: string, cursor: string): string {
    const kept = this.kept.get(cursor);
    if (!kept || kept.tool !== tool) throw new Error("There is no such page. Call the tool again without a cursor.");
    return this.page(tool, {}, kept.name, kept.rest, kept.size);
  }

  private page(tool: string, head: object, name: string, items: unknown[], size: number): string {
    let left = size - JSON.stringify(head).length;
    let n = 0;
    // Always one at least, or it would never end.
    for (; n < items.length; n++) if ((left -= JSON.stringify(items[n]).length + 1) < 0 && n > 0) break;
    const rest = items.slice(n);
    if (!rest.length) return JSON.stringify({ ...head, [name]: items });
    const cursor = `c_${randomBytes(6).toString("hex")}`;
    this.kept.set(cursor, { tool, name, rest, size });
    return JSON.stringify({ ...head, [name]: items.slice(0, n), left: rest.length, next: cursor });
  }
}
