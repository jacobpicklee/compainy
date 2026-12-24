// The tools that only look. All they know is what the basement measured already, so they're quick.
import { z } from "zod";
import type { MetricsHistory, Process, Reclaimable } from "../../../shared/basement.ts";
import type { OfficeTool } from "../../runner/types.ts";
import type { Basement, Target } from "../index.ts";
import { RANGE_IDS, SERIES } from "../observe/history.ts";
import { size } from "../observe/headline.ts";
import type { App } from "../observe/sources/apps.ts";
import type { Tool, Turn } from "./kit.ts";
import { LONG_PAGE } from "./limits.ts";
import { orderFor } from "./order.ts";
import { expandHome } from "../policy/paths.ts";

const DRAWERS = ["hardware", "displays", "devices", "macos", "apps", "brew", "extensions", "network", "changes"] as const;
const SECTIONS = [...DRAWERS, "startup", "security", "cage", "protected"] as const;
/** How long a scan of the storage may keep him waiting. It goes on without him. */
const SCAN_MS = 90_000;

const iso = (at: number) => new Date(at).toISOString();
const when = (at: number | null) => (at === null ? null : iso(at));
const count = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

const processFor = ({ pid, startedAt, kind, cpu, memory, disk, energy, bundleId, idleHours, name, path, parents, protected: guarded }: Process) => ({
  pid, startedAt, kind, cpuCores: cpu, memoryBytes: memory, diskBytesPerSecond: disk, energy,
  ...(idleHours !== null && { idleHours }),
  protected: Boolean(guarded),
  untrusted: { name, bundleId, path, parents: parents.slice(0, 6), ...(guarded && { protectedBecause: guarded.reason }) },
});

/** Fewer points, each standing for the ones around it. */
function thinned(points: MetricsHistory["points"], most: number): [string, number][] {
  const every = Math.max(1, Math.ceil(points.length / most));
  return Array.from({ length: Math.ceil(points.length / every) }, (_, i) => {
    const some = points.slice(i * every, (i + 1) * every);
    return [iso(some[0]!.at), some.reduce((sum, { value }) => sum + value, 0) / some.length];
  });
}

function historyFor({ series, unit, points }: MetricsHistory, most: number) {
  if (!points.length) return { series, unit, points: [], note: "Nothing was measured in that time." };
  const values = points.map(({ value }) => value);
  return {
    series, unit,
    min: Math.min(...points.map(({ value, low }) => low ?? value)),
    max: Math.max(...points.map(({ value, high }) => high ?? value)),
    average: values.reduce((a, b) => a + b) / values.length,
    last: values.at(-1),
    points: thinned(points, most),
  };
}

const reclaimFor = ({ id, name, bytes, items, tier, how, pick, reportOnly, scannedAt }: Reclaimable) => ({
  category: id, name, bytes, items, tier, how, ...(pick && { chooseItems: true }), ...(reportOnly && { onlyCounted: reportOnly }), scannedAt: when(scannedAt),
});

function section(basement: Basement, id: (typeof SECTIONS)[number]): { items: object[]; unavailable?: string | null; checkedAt?: string | null } {
  const all = basement.snapshot();
  switch (id) {
    case "startup":
      return { items: all.startup.map(({ id, kind, on, from, orphan, root, disabledHere, protected: guarded, name, program }) => ({ label: id, kind, on, from, orphan, root, disabledHere, protected: Boolean(guarded), untrusted: { name, program, ...(guarded && { protectedBecause: guarded.reason }) } })) };
    case "security":
      return { items: all.locks.map(({ id, name, locked, what }) => ({ id, name, on: locked, what })) };
    case "cage":
      return { items: all.cage.map(({ id, at, bytes, root, name, from }) => ({ quarantineId: id, at: when(at), bytes, needsPassword: root, untrusted: { name, from } })) };
    case "protected":
      return { items: all.guarded.map(({ name, why, manual }) => ({ byOwner: manual, untrusted: { name, why } })) };
    case "apps": {
      // With the bundle ids, which the room's list of apps doesn't have.
      const found = basement.inventory.found<App>("apps");
      const items = (found?.items ?? []).map(({ name, bundleId, version, path, system, team, bytes, lastUsed }) => ({ system, bytes, lastUsed: when(lastUsed), untrusted: { name, bundleId, version, path, signedBy: team } }));
      return { items: items.sort((a, b) => Number(a.system) - Number(b.system) || b.bytes - a.bytes), unavailable: found ? found.unavailable : "Not looked at yet.", checkedAt: when(found?.checkedAt ?? null) };
    }
    default: {
      const drawer = all.drawers.find((one) => one.id === id)!;
      return { items: drawer.rows.map(({ bad, ...row }) => ({ ...(bad && { bad }), untrusted: row })), unavailable: drawer.unavailable, checkedAt: when(drawer.checkedAt || null) };
    }
  }
}

export function lookingTools(tool: Tool, { basement, home, probe }: Turn): OfficeTool[] {
  return [
    tool("system_snapshot", "The Mac now: measurements, how much you may do by yourself, what waits for the owner, the owner's notes. Start here.", {}, { doing: "Looking at the racks" }, () => {
      const { metrics, headline, health, mode, volumes, processes, reclaimable } = basement.snapshot();
      const { cpu, load, memory, swap, disk, network, gpu, thermal, self } = metrics;
      return {
        said: headline,
        data: {
          now: when(Date.now()), localTime: new Date().toString(), headline, health, mode,
          cpu, load, memory, swap, disk, network, gpu, thermal, compainyBytes: self,
          volumes: volumes.map(({ used, total, free, name, mount }) => ({ used, total, free, untrusted: { name, mount } })),
          reclaimableBytes: reclaimable.filter(({ reportOnly }) => !reportOnly).reduce((sum, { bytes }) => sum + bytes, 0),
          biggest: processes.filter(({ measured }) => measured).slice(0, 5).map(({ pid, memory, name }) => ({ pid, memoryBytes: memory, untrusted: { name } })),
          waiting: basement.acting.waiting().map((order) => orderFor(order, basement.hasDiscord())),
          ownersNotes: basement.acting.notebook.read({ limit: 50 }).filter(({ by }) => by === "you").slice(0, 10).map(({ id, text }) => ({ id, text })),
        },
      };
    }),

    tool("metrics_history", "How measurements went over time. `disk` is what's free, `network` is both ways together, `thermal` goes from 0 (nominal) to 3 (critical), `self` is compAIny's own memory.",
      { series: z.array(z.enum(SERIES)).min(1).max(4), range: z.enum(RANGE_IDS), points: z.number().int().min(10).max(240).default(60) },
      { doing: "Looking at the gauges' history" },
      ({ series, range, points }) => ({ said: `${series.join(", ")} over ${range}`, data: { range }, list: { name: "series", items: [...new Set(series)].map((one) => historyFor(basement.read(one, range), points)) }, size: LONG_PAGE })),

    tool("processes_top", "The busiest programs. A process of macOS or root isn't measured by itself: together they are one row, with pid 0.",
      {
        sort: z.enum(["cpu", "memory", "disk", "energy"]).default("memory"), limit: z.number().int().min(1).max(50).default(10),
        by_app: z.boolean().default(false).describe("Adds up an app's processes."), include_system: z.boolean().default(true),
      },
      { doing: "Looking at the programs", paged: true },
      ({ sort, limit, by_app, include_system }) => {
        const all = basement.snapshot().processes.filter(({ kind }) => include_system || kind !== "system");
        const by = (one: Process) => one[sort] ?? 0;
        const groups = by_app ? [...Map.groupBy(all, ({ path, name }) => /^(.*?\.app)\//.exec(path ?? "")?.[1] ?? name).values()] : all.map((one) => [one]);
        const rows = groups.map((group) => {
          const [main] = group.toSorted((a, b) => Number(b.kind === "app") - Number(a.kind === "app") || a.startedAt - b.startedAt);
          const sum = (key: "cpu" | "memory" | "disk") => group.reduce((total, one) => total + one[key], 0);
          const energy = group.some((one) => one.energy !== null) ? group.reduce((total, one) => total + (one.energy ?? 0), 0) : null;
          const guarded = group.find((one) => one.protected)?.protected ?? null;
          return { ...main!, cpu: sum("cpu"), memory: sum("memory"), disk: sum("disk"), energy, protected: guarded, processes: group.length };
        }).sort((a, b) => by(b) - by(a)).slice(0, limit);
        return { said: `The first ${rows.length} by ${sort}`, data: { sort }, list: { name: "processes", items: rows.map((row) => ({ ...processFor(row), ...(by_app && { processes: row.processes }) })) } };
      }),

    tool("process_inspect", "Everything known about one process: what started it, its folder, who signed it, its ports.",
      { pid: z.number().int().min(1), started_at: z.number().int().optional().describe("`startedAt`, to make sure that it's still the same process.") },
      { doing: "Looking at a program" },
      ({ pid, started_at }) => {
        const found = basement.process(pid);
        if (started_at !== undefined && found.startedAt !== started_at) throw new Error("That process ended, and another one has its number now.");
        const { untrusted, ...rest } = processFor(found);
        return { said: found.name, data: { ...rest, ports: found.ports.map(({ port, open }) => ({ port, openToOthers: open })), untrusted: { ...untrusted, folder: found.cwd, signedBy: found.signedBy } } };
      }),

    tool("inventory_get", "What is on this Mac, one section at a time. `startup` has the labels of startup items, `cage` what was put away, `changes` what changed lately, `apps` the bundle ids.",
      { section: z.enum(SECTIONS), find: z.string().trim().max(100).optional().describe("Only what has this in it.") },
      { doing: "Going through the filing cabinet", paged: true },
      ({ section: id, find }) => {
        const { items, unavailable, checkedAt } = section(basement, id);
        const some = find ? items.filter((item) => JSON.stringify(item).toLowerCase().includes(find.toLowerCase())) : items;
        return { said: `${id}: ${count(some.length, "entry", "entries")}`, data: { section: id, ...(checkedAt && { checkedAt }), ...(unavailable && { untrusted: { unavailable } }) }, list: { name: "items", items: some }, size: LONG_PAGE };
      }),

    tool("storage_overview", "The disks, and what space could be freed by kind.", {}, { doing: "Looking at the shelves" }, () => {
      const { volumes, reclaimable, cage, metrics } = basement.snapshot();
      return {
        said: `${size(metrics.disk.free)} free`,
        data: {
          free: metrics.disk.free, total: metrics.disk.total, cageBytes: cage.reduce((sum, { bytes }) => sum + bytes, 0),
          volumes: volumes.map(({ used, total, free, name, mount }) => ({ used, total, free, untrusted: { name, mount } })),
          ...(!reclaimable.length && { note: "The storage wasn't scanned yet. storage_reclaimable with refresh does it now." }),
        },
        list: { name: "reclaimable", items: reclaimable.toSorted((a, b) => b.bytes - a.bytes).map(({ id, name, bytes, tier, reportOnly }) => ({ category: id, name, bytes, tier, ...(reportOnly && { onlyCounted: true }) })) },
      };
    }),

    tool("storage_reclaimable", "What could be freed, with how cleaning works. With `items`, the single files and folders and their ids for storage_clean.",
      {
        categories: z.array(z.string().max(64)).max(10).optional().describe("Ids of categories. All of them when left out."), items: z.boolean().default(false),
        item_limit: z.number().int().min(1).max(25).default(10).describe("Of each category, the biggest first."), min_bytes: z.number().int().min(0).default(0),
        refresh: z.boolean().default(false).describe("Scans again first, which can take a minute."),
      },
      { doing: "Sorting the junk corner", paged: true },
      async ({ categories, items, item_limit, min_bytes, refresh }) => {
        let note: string | undefined;
        if (refresh) {
          const scan = basement.rescan(["reclaimable"]).then(() => undefined, () => "The scan didn't work, so this is from the last one.");
          note = await Promise.race([scan, Bun.sleep(SCAN_MS).then(() => "The scan is still going on, so this may be from the last one.")]);
        }
        const all = basement.snapshot().reclaimable;
        const unknown = categories?.find((id) => !all.some((one) => one.id === id));
        if (unknown) throw new Error(`There is no category "${unknown}". There ${all.length === 1 ? "is" : "are"} ${all.map(({ id }) => id).join(", ") || "none, because the storage wasn't scanned yet"}.`);
        const found = all.filter(({ id, bytes }) => (!categories || categories.includes(id)) && bytes >= min_bytes).sort((a, b) => b.bytes - a.bytes);
        return {
          said: `${size(found.filter(({ reportOnly }) => !reportOnly).reduce((sum, { bytes }) => sum + bytes, 0))} in ${count(found.length, "category", "categories")}`,
          data: { ...(note && { note }) },
          list: {
            name: "reclaimable",
            items: found.map((one) => ({
              ...reclaimFor(one),
              ...(items && one.pick
                ? { choices: one.choices.toSorted((a, b) => b.bytes - a.bytes).slice(0, item_limit).map(({ id, bytes, lastUsed, path }) => ({ id, bytes, lastUsed: when(lastUsed), untrusted: { path } })) }
                : { untrusted: { sample: one.sample } }),
            })),
          },
        };
      }),

    tool("network_status", "Interfaces, DNS, VPNs, traffic, and which programs listen for connections. `probe` tests whether the internet can be reached.",
      { probe: z.boolean().default(false) }, { doing: "Looking at the network cables", paged: true },
      async ({ probe: test }) => {
        const { drawers, ports, metrics } = basement.snapshot();
        const drawer = drawers.find(({ id }) => id === "network")!;
        const internet = test ? await probe() : undefined;
        return {
          said: [`${count(ports.length, "open port")}`, internet].filter(Boolean).join(", "),
          data: { downBytesPerSecond: metrics.network.down, upBytesPerSecond: metrics.network.up, ...(internet && { internet }), untrusted: { network: drawer.rows.map(({ name, value }) => ({ name, value })), unavailable: drawer.unavailable ?? undefined } },
          list: { name: "ports", items: ports.map(({ port, pid, open, protected: guarded, address, program }) => ({ port, pid, openToOthers: open, protected: Boolean(guarded), untrusted: { address, program } })) },
        };
      }),

    tool("protected_check", "Whether these are protected, and why. Acting on them checks it again by itself.",
      {
        targets: z.array(z.strictObject({ kind: z.enum(["pid", "bundle_id", "path", "label"]), value: z.string().min(1).max(1024) })).min(1).max(25),
      },
      { doing: "Looking at what's protected" },
      ({ targets }) => {
        const found = targets.map(({ kind, value }) => {
          const target: Target = kind === "pid" ? { kind: "process", pid: Number(value) } : kind === "bundle_id" ? { kind: "app", bundleId: value } : kind === "label" ? { kind: "startup", label: value } : { kind: "path", path: expandHome(value, home) };
          if (target.kind === "process" && !Number.isInteger(target.pid)) throw new Error("A pid is a whole number.");
          const mark = basement.protects(target);
          return { protected: mark !== null, ...(mark && { code: mark.code }), untrusted: { value, ...(mark && { reason: mark.reason }) } };
        });
        const yes = found.filter((one) => one.protected).length;
        return { said: `${yes} of ${found.length} protected`, data: {}, list: { name: "targets", items: found } };
      }),
  ];
}
