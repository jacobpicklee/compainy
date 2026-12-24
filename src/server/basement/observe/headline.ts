// The line over the room, and how the Mac is doing.
import type { Health, Metrics } from "../../../shared/basement.ts";

const GB = 1e9;
const SWAP_GB = 1024 ** 3;

/** As Finder counts: "100 GB", "9.5 GB". */
export const gigabytes = (bytes: number) => `${bytes / GB >= 10 ? Math.round(bytes / GB) : (bytes / GB).toFixed(1)} GB`;

/** For what is often smaller: "340 MB". */
export const size = (bytes: number) => (bytes >= GB ? gigabytes(bytes) : `${Math.round(bytes / 1e6)} MB`);

export function headline({ disk, memory, swap }: Metrics): { headline: string; health: Health } {
  const problems: { health: Exclude<Health, "good">; text: string }[] = [];
  const left = disk.total > 0 ? disk.free / disk.total : 1;
  if (disk.total > 0) {
    if (left < 0.05 || disk.free < 10 * GB) problems.push({ health: "bad", text: "Disk critically low" });
    else if (left < 0.15 || disk.free < 25 * GB) problems.push({ health: "warn", text: "Disk low" });
  }
  if (memory.pressure === "critical") problems.push({ health: "bad", text: "Memory pressure critical" });
  if (memory.pressure === "warn") problems.push({ health: "warn", text: "Memory pressure high" });
  if (swap.used > 4 * SWAP_GB) problems.push({ health: "warn", text: "Swap high" });

  const worst = problems.find(({ health }) => health === "bad") ?? problems[0];
  const parts = [worst?.text ?? "All normal"];
  if (disk.total > 0) parts.push(`${gigabytes(disk.free)} free`);
  parts.push(`pressure ${memory.pressure}`);
  if (swap.used > 0 && (worst || swap.used >= SWAP_GB)) parts.push(`swap ${gigabytes(swap.used)}`);
  return { headline: parts.join(" · "), health: worst?.health ?? "good" };
}
