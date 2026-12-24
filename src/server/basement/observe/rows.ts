// Turns what the sources found into what the room shows.
import type { Drawer, Port, Process, StartupItem } from "../../../shared/basement.ts";
import type { BasementStore, Item } from "../store.ts";
import type { Guard } from "./guard.ts";
import type { Inventory } from "./inventory.ts";
import type { Known, Sweep } from "./processes.ts";
import { type App, appRows } from "./sources/apps.ts";
import { brewRows, type Package } from "./sources/brew.ts";
import type { Row } from "./sources/hardware.ts";
import { type Listener, reachOf } from "./sources/ports.ts";
import type { Startup } from "./sources/startup.ts";

const same = (items: Item[]) => items as Row[];
const DRAWERS: { id: string; name: string; rows: (items: Item[]) => Row[] }[] = [
  { id: "hardware", name: "Hardware", rows: same },
  { id: "displays", name: "Displays", rows: same },
  { id: "devices", name: "USB and Bluetooth", rows: same },
  { id: "macos", name: "macOS", rows: same },
  { id: "apps", name: "Apps", rows: (items) => appRows(items as App[], Date.now()) },
  { id: "brew", name: "Homebrew", rows: (items) => brewRows(items as Package[]) },
  { id: "extensions", name: "Extensions", rows: same },
  { id: "network", name: "Network", rows: same },
];

export function drawersOf(inventory: Inventory, store: BasementStore): Drawer[] {
  const drawers = DRAWERS.map(({ id, name, rows }): Drawer => {
    const found = inventory.found(id);
    if (!found) return { id, name, rows: [], unavailable: "Not looked at yet.", checkedAt: 0 };
    // Without its key, which only the store needs.
    const shown = found.items.length ? rows(found.items).map(({ key: _, ...row }) => row) : [];
    return { id, name, rows: shown, unavailable: found.unavailable, checkedAt: found.checkedAt };
  });
  const changes = store.changes(60);
  const when = (at: number) => new Date(at).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  return [...drawers, { id: "changes", name: "What changed", rows: changes.map(({ at, text }) => ({ name: text, value: when(at) })), unavailable: null, checkedAt: changes[0]?.at ?? 0 }];
}

export const startupRows = (items: Startup[], guard: Guard): StartupItem[] =>
  items.map(({ key: id, name, kind, program, on, from, orphan, root, plist }) => ({
    id, name, kind, program, on, from, orphan, root,
    protected: shown(guard.find(kind === "login_item" ? { kind: "path", path: program ?? "" } : { kind: "startup", label: id, ...(plist && { plist }), ...(program && { program }) })),
    // Turning things off comes with a later stage.
    disabledHere: false,
  }));

const WORDS = { everywhere: "every address", tailnet: "Tailscale" };
export function portRow(listener: Pick<Listener, "port" | "address" | "pid" | "program">, sweep: Sweep, guard: Guard): Port {
  const { port, address, pid, program } = listener;
  const reach = reachOf(address);
  return {
    port, pid,
    address: reach === "everywhere" || reach === "tailnet" ? WORDS[reach] : address,
    program: (pid && sweep.get(pid)?.name) || program,
    open: reach === "everywhere" || reach === "network",
    protected: pid ? shown(guard.known(pid)) : null,
  };
}

/** Without what only the server needs to know. */
export const shown = (mark: { reason: string; guardedId: string } | null) => mark && { reason: mark.reason, guardedId: mark.guardedId };

export function processRow(one: Known, sweep: Sweep, guard: Guard, bundleId: string | null): Process {
  const { pid, startedAt, name, kind, cpu, memory, disk, energy, path, measured } = one;
  return { pid, startedAt, name, bundleId, kind, cpu, memory, disk, energy: measured ? energy : null, path, parents: sweep.parents(pid), protected: shown(guard.known(pid)), idleHours: null, measured };
}

/** Everything that macOS doesn't tell about one by one, as one row: what's used, less what is known. */
export function systemRow(used: { cpu: number; memory: number }, measured: { cpu: number; memory: number }): Process {
  return {
    pid: 0, startedAt: 0, name: "System, not measured one by one", bundleId: null, kind: "system",
    cpu: Math.max(0, used.cpu - measured.cpu), memory: Math.max(0, used.memory - measured.memory), disk: 0, energy: null,
    path: null, parents: [], protected: null, idleHours: null, measured: false,
  };
}
