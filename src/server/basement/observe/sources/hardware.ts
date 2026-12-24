// The Mac itself, its displays, and what's plugged in or paired. Never serial numbers, hardware
// ids or addresses: they're left out here, so they're never stored.
import type { Drawer } from "../../../../shared/basement.ts";
import type { Item } from "../../store.ts";
import { every, type Source } from "../inventory.ts";
import { ask, type Run, Unavailable } from "../run.ts";

/** A row of a drawer as it is. */
export type Row = Item & Drawer["rows"][number];
export const row = (name: string, value: string, more: { note?: string; bad?: boolean; key?: string } = {}): Row => ({ key: more.key ?? name, name, value, ...(more.note && { note: more.note }), ...(more.bad && { bad: true }) });

type Fields = { [key: string]: unknown };
const text = (value: unknown) => (typeof value === "string" ? value : typeof value === "number" ? String(value) : "");
const list = (value: unknown) => (Array.isArray(value) ? (value.filter((one) => typeof one === "object" && one !== null) as Fields[]) : []);

async function profile(run: Run, ...types: string[]): Promise<Record<string, Fields[]>> {
  const out = await ask(run, ["/usr/sbin/system_profiler", "-json", ...types], { timeout: 20_000 });
  try {
    const all = JSON.parse(out) as Fields;
    return Object.fromEntries(types.map((type) => [type, list(all[type])]));
  } catch {
    throw new Unavailable("system_profiler said something that can't be read.");
  }
}

export function hardwareRows({ SPHardwareDataType: [mac = {}] = [], SPMemoryDataType: [memory = {}] = [], SPNVMeDataType: disks = [] }: Record<string, Fields[]>): Row[] {
  const rows: Row[] = [];
  const add = (name: string, value: string, more?: Parameters<typeof row>[2]) => value && rows.push(row(name, value, more));
  add("Mac", [text(mac.machine_name), text(mac.machine_model) && `(${text(mac.machine_model)})`].filter(Boolean).join(" "));
  add("Chip", text(mac.chip_type) || text(mac.cpu_type));
  // "proc 10:0:6:4": all, and then each kind, from the fastest. Older versions of macOS have no "super" there.
  const [cores, ...kinds] = text(mac.number_processors).replace(/^proc /, "").split(":");
  const each = ["efficiency", "performance", "super"].flatMap((kind, i) => (Number(kinds.at(-1 - i)) ? [`${kinds.at(-1 - i)} ${kind}`] : []));
  add("Cores", each.length > 1 ? `${cores} (${each.reverse().join(", ")})` : (cores ?? ""));
  add("Memory", [text(mac.physical_memory), text(memory.dimm_type)].filter(Boolean).join(" "));
  for (const disk of disks.flatMap((controller) => list(controller._items))) {
    const smart = text(disk.spnvme_smart_status) || text(disk.smart_status);
    add("Storage", [text(disk.device_model) || text(disk._name), text(disk.size)].filter(Boolean).join(", "), { note: smart && `SMART: ${smart}`, bad: /fail/i.test(smart), key: `disk:${text(disk._name)}` });
  }
  add("Firmware", text(mac.boot_rom_version));
  return rows;
}

export function displayRows({ SPDisplaysDataType: cards = [] }: Record<string, Fields[]>): Row[] {
  return cards.flatMap((card) => {
    const cores = text(card.sppci_cores);
    const displays = list(card.spdisplays_ndrvs).map((display, i) => {
      const name = text(display._name);
      return row(name && name !== "spdisplays_display" ? name : "Display", text(display._spdisplays_resolution) || text(display._spdisplays_pixels), { note: display.spdisplays_main === "spdisplays_yes" ? "The main one" : "", key: `display:${name}:${i}` });
    });
    return [row("Graphics", [text(card.sppci_model) || text(card._name), cores && `${cores} cores`].filter(Boolean).join(", "), { key: `card:${text(card._name)}` }), ...displays];
  });
}

export function deviceRows({ SPUSBHostDataType: buses = [], SPBluetoothDataType: radios = [] }: Record<string, Fields[]>): Row[] {
  const usb = (items: Fields[]): Row[] =>
    items.flatMap((item) => {
      const vendor = text(item.USBDeviceKeyVendorName);
      return [...(text(item._name) ? [row(text(item._name), "USB", { note: vendor, key: `usb:${vendor}:${text(item._name)}` })] : []), ...usb(list(item._items))];
    });
  const paired = (names: unknown, value: string) =>
    list(names).flatMap((one) => Object.entries(one).map(([name, about]) => row(name, value, { note: text((about as Fields | null)?.device_minorType), key: `bluetooth:${name}` })));
  return [
    // The buses themselves are part of the Mac.
    ...buses.flatMap((bus) => usb(list(bus._items))),
    ...radios.flatMap((radio) => [
      row("Bluetooth", text((radio.controller_properties as Fields | undefined)?.controller_state) === "attrib_on" ? "On" : "Off"),
      ...paired(radio.device_connected, "Bluetooth, connected"),
      ...paired(radio.device_not_connected, "Bluetooth, not connected"),
    ]),
  ];
}

const tell = (what: string): Source<Row>["tell"] => (kind, item, before) =>
  kind === "changed" ? `${item.name}: ${before!.value} is now ${item.value}` : `${kind === "added" ? `New ${what}` : `${what[0]!.toUpperCase()}${what.slice(1)} gone`}: ${item.name}`;

export const hardware: Source<Row> = {
  id: "hardware",
  part: "drawers",
  every: every.days(1),
  timeout: 25_000,
  look: async ({ run }) => hardwareRows(await profile(run, "SPHardwareDataType", "SPMemoryDataType", "SPNVMeDataType")),
  tell: tell("hardware"),
};
export const displays: Source<Row> = {
  id: "displays",
  part: "drawers",
  every: every.days(1),
  timeout: 25_000,
  look: async ({ run }) => displayRows(await profile(run, "SPDisplaysDataType")),
  tell: tell("display"),
};
export const devices: Source<Row> = {
  id: "devices",
  part: "drawers",
  every: every.days(1),
  timeout: 25_000,
  look: async ({ run }) => deviceRows(await profile(run, "SPUSBHostDataType", "SPBluetoothDataType")),
  // Whether something paired is near changes all day.
  tell: (kind, item, before) => (kind === "changed" ? null : tell("device")!(kind, item, before)),
};
