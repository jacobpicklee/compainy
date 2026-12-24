import { expect, test } from "bun:test";
import { appRows, appsIn } from "./apps.ts";
import { brewRows, packagesOf } from "./brew.ts";
import { mounts, volumesOf } from "./disks.ts";
import { deviceRows, displayRows, hardwareRows } from "./hardware.ts";
import { listeners, ports, reachOf } from "./ports.ts";
import { extensionRows, locksOf, updateRows, vpnRows } from "./system.ts";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { tempFolder } from "../../../engine/testing.ts";
import { portsOf } from "../served.ts";
import { FakeTable } from "../testing.ts";

const plain = (rows: { name: string; value: string }[]) => rows.map(({ name, value }) => `${name}: ${value}`);

test("hardware, displays and devices, without serial numbers", () => {
  const mac = { machine_name: "Mac mini", machine_model: "Mac14,12", chip_type: "Apple M2 Pro", number_processors: "proc 10:0:6:4", physical_memory: "16 GB", serial_number: "SECRET" };
  const rows = hardwareRows({ SPHardwareDataType: [mac], SPMemoryDataType: [{ dimm_type: "LPDDR5" }], SPNVMeDataType: [{ _items: [{ _name: "disk0", device_model: "SSD", size: "500 GB", smart_status: "Failing" }] }] });
  expect(plain(rows)).toEqual(["Mac: Mac mini (Mac14,12)", "Chip: Apple M2 Pro", "Cores: 10 (6 performance, 4 efficiency)", "Memory: 16 GB LPDDR5", "Storage: SSD, 500 GB"]);
  expect(rows.at(-1)).toMatchObject({ bad: true, note: "SMART: Failing" });
  expect(JSON.stringify(rows)).not.toContain("SECRET");
  expect(hardwareRows({})).toEqual([]);
  expect(plain(displayRows({ SPDisplaysDataType: [{ sppci_model: "Apple M2 Pro", sppci_cores: "16", spdisplays_ndrvs: [{ _name: "LG", _spdisplays_resolution: "2560 x 1440" }] }] }))).toEqual(["Graphics: Apple M2 Pro, 16 cores", "LG: 2560 x 1440"]);
  const devices = deviceRows({
    SPUSBHostDataType: [{ _name: "USB31Bus", _items: [{ _name: "Hub", _items: [{ _name: "Keyboard", USBDeviceKeyVendorName: "Keychron", USBDeviceKeySerialNumber: "SECRET" }] }] }],
    SPBluetoothDataType: [{ controller_properties: { controller_state: "attrib_on" }, device_connected: [{ Mouse: { device_address: "SECRET", device_minorType: "Mouse" } }] }],
  });
  expect(plain(devices)).toEqual(["Hub: USB", "Keyboard: USB", "Bluetooth: On", "Mouse: Bluetooth, connected"]);
  expect(JSON.stringify(devices)).not.toContain("SECRET");
});

test("waiting updates", () => {
  const out = "Software Update found the following new or updated software:\n* Label: macOS 27.4-27E1\n\tTitle: macOS 27.4, Version: 27.4, Size: 3000KiB, Recommended: YES, Action: restart, \n";
  expect(updateRows(out)).toEqual([{ key: "update:macOS 27.4-27E1", name: "Update: macOS 27.4", value: "27.4", note: "recommended, needs a restart" }]);
  expect(updateRows("No new software available.")).toEqual([]);
});

test("a security setting is news only when it isn't as it was at first", () => {
  const first = { filevault: false, sip: true } as Record<string, boolean>;
  const locks = locksOf([{ key: "filevault", locked: false }, { key: "sip", locked: false }, { key: "firewall", locked: null }], (id) => first[id]!);
  expect(locks.map(({ id, locked, sinceFirstSeen }) => [id, locked, sinceFirstSeen])).toEqual([["sip", false, false], ["filevault", false, true], ["firewall", null, false]]);
});

test("extensions and VPNs", () => {
  const out = "1 extension(s)\n--- com.apple.system_extension.network_extension\nenabled\tactive\tteamID\tbundleID (version)\tname\t[state]\n*\t*\tW5364\tio.tailscale.ext (1.2/3)\tTailscale\t[activated enabled]\n";
  expect(extensionRows(out)).toEqual([{ key: "io.tailscale.ext", name: "Tailscale", value: "activated enabled", note: "io.tailscale.ext (1.2/3), by W5364" }]);
  expect(vpnRows('* (Connected)      ABC-1 VPN (io.tailscale) "Tailscale"   [VPN:io.tailscale]')).toMatchObject([{ name: "Tailscale", value: "VPN, connected" }]);
});

const NETSTAT = `Active Internet connections (including servers)
Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)      rxbytes      txbytes  rhiwat  shiwat    process:pid    state  options
tcp4       0      0  127.0.0.1.4600         *.*                    LISTEN             0            0  131072  131072 bun:500        00100 00000006
tcp4       0      0  *.4600                 *.*                    LISTEN             0            0  131072  131072 bun:500        00100 00000006
tcp6       0      0  fd7a:115c:a1e0::1.443  *.*                    LISTEN             0            0  131072  131072 Some App:77    00100 00000006
tcp6       0      0  fe80::1%lo0.99         *.*                    LISTEN             0            0  131072  131072 launchd:1      00100 00000006
tcp4       0      0  127.0.0.1.50000        127.0.0.1.4600         ESTABLISHED        5            5  131072  131072 curl:9         00102 00000000
`;
test("listening ports, each as far as it can be reached", async () => {
  expect(listeners(NETSTAT)).toHaveLength(4);
  const table = new FakeTable({ pid: 500, path: "/opt/bun" });
  const found = await ports(table).look({ run: async () => ({ code: 0, out: NETSTAT, error: "" }), last: () => [] });
  expect(found.map(({ port, reach, program, pid }) => [port, reach, program, pid])).toEqual([[4600, "everywhere", "bun", 500], [443, "tailnet", "Some App", 77], [99, "network", "launchd", 1]]);
  expect(["127.0.0.1", "::1", "100.84.2.1", "100.20.2.1", "192.168.1.2", "::"].map(reachOf)).toEqual(["this Mac", "this Mac", "tailnet", "network", "network", "everywhere"]);
});

test("volumes, without macOS's own small containers", () => {
  const mounted = mounts("/dev/disk3s1s1 on / (apfs, sealed, local, read-only)\n/dev/disk3s5 on /System/Volumes/Data (apfs, local)\nmap auto_home on /home (autofs)\n");
  const volume = (id: string, name: string, role: string) => `<dict><key>DeviceIdentifier</key><string>${id}</string><key>Name</key><string>${name}</string><key>Roles</key><array><string>${role}</string></array><key>CapacityInUse</key><integer>10</integer></dict>`;
  const container = (...volumes: string[]) => `<dict><key>CapacityCeiling</key><integer>500</integer><key>CapacityFree</key><integer>100</integer><key>Volumes</key><array>${volumes.join("")}</array></dict>`;
  const list = `<?xml version="1.0"?><plist version="1.0"><dict><key>Containers</key><array>${container(volume("disk1s1", "iSCPreboot", "Preboot"))}${container(volume("disk3s1", "Macintosh HD", "System"), volume("disk3s5", "Data", "Data"))}</array></dict></plist>`;
  expect(volumesOf(list, mounted)).toEqual([
    { key: "/dev/disk3s1", name: "Macintosh HD (system)", mount: "/", used: 10, total: 500, free: 100, startup: true },
    { key: "/dev/disk3s5", name: "Data", mount: "/System/Volumes/Data", used: 10, total: 500, free: 100, startup: true },
  ]);
});

test("apps are found in folders, but not inside other apps", async () => {
  const root = tempFolder();
  for (const path of ["A.app/Contents/Helper.app", "Games/B.app", "Games/Deep/Deeper/C.app"]) mkdirSync(join(root, path), { recursive: true });
  expect(await appsIn(root, 2)).toEqual([join(root, "A.app"), join(root, "Games/B.app")]);
  rmSync(root, { recursive: true });
});

test("apps and packages are summed up first", () => {
  const now = Date.parse("2026-12-24");
  const app = (name: string, more = {}) => ({ key: `/Applications/${name}.app`, path: "", name, bundleId: name, version: "1", system: false, team: "Somebody", signedAt: 0, bytes: 2e9, lastUsed: now, ...more });
  const rows = appRows([app("Old", { lastUsed: 1 }), app("Odd", { team: "" }), app("Notes", { system: true })], now);
  expect(plain(rows)).toEqual(["Installed: 2 apps, 4.0 GB", "Unused for 90 days: 1 apps, 2.0 GB", "Not signed by anybody known: 1", "Odd: 1, 2.0 GB", "Old: 1, 2.0 GB"]);
  const info = JSON.stringify({ formulae: [{ name: "git", installed: [{ version: "2.45" }] }], casks: [{ token: "font", installed: null }] });
  const packages = packagesOf(info, JSON.stringify({ formulae: [{ name: "git", current_version: "2.46" }], casks: [] }));
  expect(brewRows(packages).map(({ value, note }) => [value, note])).toEqual([["1 installed, 1 outdated", "git 2.45 → 2.46"], ["1 installed, 0 outdated", undefined]]);
  // Offline, what's installed is still known.
  expect(packagesOf(info, "").map(({ latest }) => latest)).toEqual([null, null]);
  expect(() => packagesOf("Error", "")).toThrow("can't be read");
});

test("the ports Tailscale passes on to", () => {
  const web = (Proxy: string) => ({ "mac.ts.net:443": { Handlers: { "/": { Proxy } } } });
  expect(portsOf({ Web: web("http://127.0.0.1:4600"), Foreground: { x: { Web: web("8080") } }, Services: { y: { Web: web("https+insecure://localhost:9000/x") } } })).toEqual([4600, 8080]);
  expect(portsOf({ Web: web("http://192.168.1.4:80") })).toEqual([]);
});
