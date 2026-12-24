// The basement's slash commands: what there is, and what the ones that only look say.
import type { BasementSnapshot, Process } from "../../shared/basement.ts";
import { memory, percent, rate, valueOf } from "../../web/lib/basement-text.ts";
import { techOf } from "../../web/lib/basement.ts";
import { size } from "../../web/lib/text.ts";
import { clean } from "../basement/policy/index.ts";
import type { Command } from "./api.ts";
import { quoted, since } from "./cards.ts";

const ROWS = 10;

export const COMMANDS: Command[] = [
  { name: "status", description: "How this Mac is doing, and what waits for you" },
  { name: "top", description: "The busiest programs", option: { name: "by", description: "What to sort them by", required: false, choices: [{ name: "CPU", value: "cpu" }, { name: "Memory", value: "memory" }, { name: "Disk", value: "disk" }] } },
  { name: "storage", description: "The disks, and what could be freed" },
  { name: "stop", description: "Stop what the tech is doing now" },
  { name: "pause", description: "The red button: nothing runs until you resume" },
  { name: "resume", description: "Let the basement go on after a pause" },
  // Autopilot can only be turned on in the room.
  { name: "mode", description: "How much the tech may do by himself", option: { name: "level", description: "Autopilot is only in the basement", required: true, choices: [{ name: "Observe", value: "observe" }, { name: "Assist", value: "assist" }] } },
  { name: "new", description: "Start a new conversation with the tech" },
];

export const MODES = { observe: "Observe", assist: "Assist", autopilot: "Autopilot" };

export function status(now: BasementSnapshot): string {
  const tech = techOf(now);
  const waiting = now.orders.filter(({ state }) => state === "pending");
  const listed = waiting.slice(0, 8);
  return [
    `**${quoted(now.headline, 200)}**`,
    `${now.paused ? "Paused" : MODES[now.mode]} · ${tech.name}: ${quoted(tech.doing, 100)}`,
    `CPU ${valueOf("cpu", now)} · memory ${valueOf("memory", now)} · swap ${valueOf("swap", now).toLowerCase()} · disk ${valueOf("disk", now)}`,
    ...(waiting.length ? ["**Waits for you**", ...listed.map(({ title, expiresAt }) => `- ${quoted(title, 120)}, expires ${since(expiresAt)}`)] : ["Nothing waits for you."]),
    ...(waiting.length > listed.length ? [`- and ${waiting.length - listed.length} more`] : []),
  ].join("\n");
}

export function top({ processes }: Pick<BasementSnapshot, "processes">, by = "cpu"): string {
  const key = (["cpu", "memory", "disk"] as const).find((one) => one === by) ?? "cpu";
  const rows = processes.filter(({ measured }) => measured).sort((a, b) => b[key] - a[key]).slice(0, ROWS);
  if (!rows.length) return "Nothing is measured yet. Try again in a moment.";
  const line = (name: string, cpu: string, mem: string, disk: string) => `${name.padEnd(24)}${cpu.padStart(6)}${mem.padStart(9)}${disk.padStart(11)}`;
  const nameOf = ({ name, protected: guard }: Process) => `${clean(name.replaceAll("`", "'"), 21)}${guard ? " *" : ""}`;
  const table = rows.map((one) => line(nameOf(one), percent(one.cpu), memory(one.memory), rate(one.disk)));
  return `\`\`\`\n${[line("", "CPU", "Memory", "Disk"), ...table].join("\n")}\n\`\`\`${rows.some((one) => one.protected) ? "\n-# * protected: the tech can't touch it" : ""}`;
}

export function storage({ volumes, reclaimable }: Pick<BasementSnapshot, "volumes" | "reclaimable">): string {
  const kinds = reclaimable.filter(({ bytes }) => bytes > 0).sort((a, b) => b.bytes - a.bytes);
  const free = kinds.filter(({ reportOnly }) => reportOnly === null).reduce((sum, { bytes }) => sum + bytes, 0);
  return [
    ...(volumes.length ? volumes.slice(0, 6).map(({ name, free, total }) => `**${quoted(name, 60)}**: ${size(free)} free of ${size(total)}`) : ["The disks haven't been looked at yet."]),
    ...(kinds.length
      ? [`**Could be freed**, about ${size(free)}`, ...kinds.slice(0, ROWS).map(({ name, bytes, reportOnly }) => `- ${quoted(name, 60)}: ${size(bytes)}${reportOnly === null ? "" : " (only shown)"}`), `-# Measured ${since(Math.min(...kinds.map(({ scannedAt }) => scannedAt)))}`]
      : ["Nothing to free was found."]),
  ].join("\n");
}
