// The volumes of the disks, as APFS counts them.
import type { Volume } from "../../../../shared/basement.ts";
import { statfs } from "node:fs/promises";
import type { Item } from "../../store.ts";
import { every, type Source } from "../inventory.ts";
import { dicts, number, parsePlist, string, strings } from "../plist.ts";
import { ask, Unavailable } from "../run.ts";

/** `startup`: on the disk that the Mac starts from, whose free space is measured all the time. */
export type Disk = Item & Volume & { startup: boolean };

/** Reads `mount`: where each device is. */
export function mounts(out: string): Map<string, { at: string; local: boolean }> {
  return new Map([...out.matchAll(/^(\S.*?) on (\/.*) \(([^()]*)\)$/gm)].map(([, device, at, options]) => [device!, { at: at!, local: options!.split(", ").includes("local") }]));
}

export function volumesOf(list: string, mounted: ReturnType<typeof mounts>): Disk[] {
  const plist = parsePlist(Buffer.from(list));
  if (!plist) throw new Unavailable("diskutil said something that can't be read.");
  return dicts(plist.Containers).flatMap((container) => {
    const volumes = dicts(container.Volumes).map((volume) => {
      const device = `/dev/${string(volume.DeviceIdentifier)}`;
      // The system runs from a snapshot of its volume, which has a number more.
      const mount = [...mounted].find(([name]) => name === device || (name.startsWith(device) && /^s\d+$/.test(name.slice(device.length))))?.[1].at ?? "";
      return { name: string(volume.Name), role: strings(volume.Roles)[0] ?? "", used: number(volume.CapacityInUse), mount, device };
    });
    const startup = volumes.some(({ mount }) => mount === "/");
    // macOS also has small containers of its own, to start and to recover from.
    if (!startup && !volumes.some(({ mount }) => mount.startsWith("/Volumes/"))) return [];
    return volumes.map(({ name, role, used, mount, device }) => ({
      key: device,
      name: role && role !== name ? `${name} (${role.toLowerCase()})` : name,
      mount,
      used,
      total: number(container.CapacityCeiling),
      free: number(container.CapacityFree),
      startup,
    }));
  });
}

export const volumes: Source<Disk> = {
  id: "volumes",
  part: "volumes",
  every: every.hours(1),
  timeout: 25_000,
  watch: ["/Volumes"],
  passing: ["used", "free"],
  async look({ run }) {
    const mounted = mounts(await ask(run, ["/sbin/mount"]));
    const apfs = volumesOf(await ask(run, ["/usr/sbin/diskutil", "apfs", "list", "-plist"], { timeout: 20_000 }), mounted);
    const others = [...mounted].filter(([, { at, local }]) => local && at.startsWith("/Volumes/") && !apfs.some(({ mount }) => mount === at));
    const rest = others.map(async ([device, { at }]): Promise<Disk[]> => {
      const size = await statfs(at).catch(() => null);
      if (!size) return [];
      const [total, free] = [size.blocks * size.bsize, size.bavail * size.bsize];
      return [{ key: device, name: at.slice("/Volumes/".length), mount: at, used: total - free, total, free, startup: false }];
    });
    return [...apfs, ...(await Promise.all(rest)).flat()];
  },
  tell: (kind, item) => (kind === "changed" ? null : `Volume ${kind === "added" ? "appeared" : "gone"}: ${item.name}`),
};
