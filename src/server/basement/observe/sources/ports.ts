// Which programs listen for connections, of every user.
import type { Item } from "../../store.ts";
import { every, type Source } from "../inventory.ts";
import type { ProcessTable } from "../table.ts";
import { ask } from "../run.ts";

/** Where a port can be reached from. The tailnet is the owner's own devices. */
export type Reach = "this Mac" | "tailnet" | "network" | "everywhere";
export type Listener = Item & { port: number; address: string; reach: Reach; pid: number | null; program: string; path: string | null };

export function reachOf(address: string): Reach {
  if (address === "*" || address === "0.0.0.0" || address === "::") return "everywhere";
  if (address === "::1" || address.startsWith("127.")) return "this Mac";
  const [a, b] = address.split(".").map(Number);
  if ((a === 100 && b! >= 64 && b! < 128) || address.toLowerCase().startsWith("fd7a:115c:a1e0:")) return "tailnet";
  return "network";
}
const REACHES: Reach[] = ["this Mac", "tailnet", "network", "everywhere"];

/** Reads the listening rows of `netstat -anvl -p tcp`. The program is "name:pid", and its name can have spaces. */
export function listeners(out: string): { address: string; port: number; program: string; pid: number | null }[] {
  return out.split("\n").flatMap((line) => {
    const match = /^tcp\S*\s+\d+\s+\d+\s+(\S+)\.(\d+)\s+\S+\s+LISTEN\s+\d+\s+\d+\s+\d+\s+\d+\s+(.*):(\d+)\s+[0-9a-f]{5}\s/.exec(line);
    return match ? [{ address: match[1]!.replace(/%.*/, ""), port: Number(match[2]), program: match[3]!, pid: Number(match[4]) || null }] : [];
  });
}

export const ports = (table: ProcessTable): Source<Listener> => ({
  id: "ports",
  part: "ports",
  every: every.minutes(5),
  timeout: 15_000,
  // The same program under another pid is nothing new.
  passing: ["pid"],
  async look({ run }) {
    const found = new Map<string, Listener>();
    for (const { address, port, program, pid } of listeners(await ask(run, ["/usr/sbin/netstat", "-anvl", "-p", "tcp"], { timeout: 5000 }))) {
      const path = pid && table.path(pid);
      const key = `${port}:${path || program}`;
      const reach = reachOf(address);
      const other = found.get(key);
      // One program at several addresses counts once, as the one that reaches furthest.
      if (!other || REACHES.indexOf(reach) > REACHES.indexOf(other.reach)) found.set(key, { key, port, address, reach, pid, program, path: path || null });
    }
    return [...found.values()];
  },
  // What only this Mac can reach comes and goes with every build.
  tell: (kind, { port, program, reach }) => (reach === "this Mac" || kind === "changed" ? null : `${kind === "added" ? "New listening port" : "Port closed"}: ${program} on ${port}`),
});
