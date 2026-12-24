// macOS: its version and updates, its security settings, its extensions, and the network.
import { getServers } from "node:dns";
import { networkInterfaces } from "node:os";
import type { Lock } from "../../../../shared/basement.ts";
import type { Item } from "../../store.ts";
import { every, type Source } from "../inventory.ts";
import { startedAt } from "../mac.ts";
import { readPlist } from "../plist.ts";
import { ask, type Run } from "../run.ts";
import { type Row, row } from "./hardware.ts";

// ---- macOS

/** Reads `softwareupdate --list`. */
export function updateRows(out: string): Row[] {
  const lines = out.split("\n");
  return lines.flatMap((line, i) => {
    const label = /^\s*\* Label: (.+)$/.exec(line)?.[1]?.trim();
    if (!label) return [];
    const about = lines[i + 1] ?? "";
    const field = (name: string) => new RegExp(`${name}: ([^,]+)`).exec(about)?.[1]?.trim() ?? "";
    const notes = [field("Recommended") === "YES" && "recommended", field("Action") === "restart" && "needs a restart"].filter(Boolean).join(", ");
    return [row(`Update: ${field("Title") || label}`, field("Version") || "waiting", { note: notes, key: `update:${label}` })];
  });
}

export const macos: Source<Row> = {
  id: "macos",
  part: "drawers",
  every: every.days(1),
  timeout: 75_000,
  async look({ run }) {
    const [version, build] = [await ask(run, ["/usr/bin/sw_vers", "-productVersion"]), await ask(run, ["/usr/bin/sw_vers", "-buildVersion"])];
    const about = [row("Version", `macOS ${version.trim()} (${build.trim()})`), row("Started", new Date(startedAt() * 1000).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" }))];
    // It asks Apple, so it can fail while the rest is fine. What it finds goes to either output.
    const { code, out } = await run(["/usr/sbin/softwareupdate", "--list"], { timeout: 60_000 });
    if (code !== 0) return [...about, row("Updates", "Couldn't ask Apple")];
    const updates = updateRows(out);
    return [...about, row("Updates", updates.length ? `${updates.length} waiting` : "None waiting"), ...updates];
  },
  tell: (kind, item, before) => (item.name === "Version" && kind === "changed" ? `macOS updated: ${before!.value} to ${item.value}` : item.key.startsWith("update:") && kind === "added" ? `New ${item.name[0]!.toLowerCase()}${item.name.slice(1)}` : null),
};

// ---- Security settings

export type Setting = Item & { key: Lock["id"]; locked: boolean | null };

const NAMES: Record<Lock["id"], string> = {
  sip: "System Integrity Protection",
  gatekeeper: "Gatekeeper",
  filevault: "FileVault",
  firewall: "Firewall",
  autologin: "Log in by itself",
  updates: "Security updates",
};
const WHAT: Record<Lock["id"], { locked: string; open: string }> = {
  sip: { locked: "Keeps even admin programs away from macOS's own files.", open: "Off: programs with admin rights can change macOS itself." },
  gatekeeper: { locked: "Checks apps before they open for the first time.", open: "Off: apps open without being checked first." },
  filevault: { locked: "The disk can only be read with your password.", open: "Off: anyone who takes the Mac's disk can read it. It's yours to turn on in System Settings." },
  firewall: { locked: "Decides which programs can be reached from your network.", open: "Off: programs that listen on every address can be reached from your network." },
  autologin: { locked: "Off, so the Mac asks for a password when it starts.", open: "On: the Mac logs in by itself when it starts. Anyone at the keyboard is you." },
  updates: { locked: "Security fixes are installed by themselves.", open: "Off: security fixes wait until you install them." },
};
const ORDER = Object.keys(NAMES) as Lock["id"][];

const says = async (run: Run, command: string[], yes: RegExp, no: RegExp) => {
  const { out, error } = await run(command, { timeout: 5000 });
  return yes.test(out + error) ? true : no.test(out + error) ? false : null;
};

export const security: Source<Setting> = {
  id: "security",
  part: "locks",
  every: every.hours(6),
  timeout: 40_000,
  async look({ run }) {
    const login = await readPlist("/Library/Preferences/com.apple.loginwindow.plist");
    const updates = await readPlist("/Library/Preferences/com.apple.SoftwareUpdate.plist");
    // A missing setting isn't one that's off.
    const both = [updates?.CriticalUpdateInstall, updates?.ConfigDataInstall];
    return [
      { key: "sip", locked: await says(run, ["/usr/bin/csrutil", "status"], /status: enabled/, /status: disabled/) },
      { key: "gatekeeper", locked: await says(run, ["/usr/sbin/spctl", "--status"], /assessments enabled/, /assessments disabled/) },
      { key: "filevault", locked: await says(run, ["/usr/bin/fdesetup", "status"], /FileVault is On/, /FileVault is Off/) },
      { key: "firewall", locked: await says(run, ["/usr/libexec/ApplicationFirewall/socketfilterfw", "--getglobalstate"], /State = [12]/, /State = 0/) },
      { key: "autologin", locked: login && !login.autoLoginUser },
      { key: "updates", locked: both.includes(false) || both.includes(0) ? false : both.every((one) => one === true || one === 1) ? true : null },
    ];
  },
  tell: (_, item, before) => (item.locked === null || !before || before.locked === null ? null : `${NAMES[item.key]}: ${item.locked ? "locked" : "unlocked"}`),
};

/** `first` says how a setting was when the basement first saw it. */
export function locksOf(settings: Setting[], first: (id: Lock["id"], locked: boolean) => boolean): Lock[] {
  return [...settings]
    .sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key))
    .map(({ key: id, locked }) => ({
      id,
      name: NAMES[id],
      locked,
      what: locked === null ? "It couldn't be read." : WHAT[id][locked ? "locked" : "open"],
      sinceFirstSeen: locked !== null && first(id, locked) === locked,
    }));
}

// ---- Extensions

/** Reads `systemextensionsctl list`. Its columns are between tabs. */
export function extensionRows(out: string): Row[] {
  return out.split("\n").flatMap((line) => {
    const [team, id, name, state] = line.split("\t").map((field) => field.trim()).filter(Boolean).slice(-4);
    if (!state?.startsWith("[") || state === "[state]" || !id || id.startsWith("com.apple.")) return [];
    return [row(name!, state.slice(1, -1), { note: `${id}, by ${team}`, key: id.split(" ")[0]! })];
  });
}

export const extensions: Source<Row> = {
  id: "extensions",
  part: "drawers",
  every: every.days(1),
  timeout: 15_000,
  look: async ({ run }) => extensionRows(await ask(run, ["/usr/bin/systemextensionsctl", "list"])),
  tell: (kind, item) => `System extension ${kind === "added" ? "installed" : kind === "removed" ? "removed" : `is now ${item.value}`}: ${item.name}`,
};

// ---- Network, without the names of Wi-Fi networks or hardware addresses

/** Reads `scutil --nc list`. */
export const vpnRows = (out: string): Row[] =>
  [...out.matchAll(/\((Connected|Disconnected|Connecting|Disconnecting|Invalid)\)\s+\S+\s+\S+\s+(?:\([^)]*\)\s+)?"([^"]*)"/g)].map(([, state, name]) => row(name!, `VPN, ${state!.toLowerCase()}`, { key: `vpn:${name}` }));

export const network: Source<Row> = {
  id: "network",
  part: "drawers",
  every: every.minutes(5),
  timeout: 15_000,
  async look({ run }) {
    const addresses = Object.entries(networkInterfaces()).flatMap(([name, list = []]) => {
      const own = list.filter(({ internal, address }) => !internal && !/^(fe80:|169\.254\.)/i.test(address));
      const v4 = own.filter(({ family }) => family === "IPv4").map(({ address }) => address).sort();
      // The IPv6 ones change every day.
      const value = v4.length ? v4.join(", ") : own.length ? "IPv6 only" : "";
      return value && !/^(awdl|llw|ap)/.test(name) ? [row(name, value, { key: `interface:${name}` })] : [];
    });
    const primary = /^Network interfaces: (\S+)/m.exec((await run(["/usr/sbin/scutil", "--nwi"], { timeout: 5000 })).out)?.[1];
    const vpns = vpnRows((await run(["/usr/sbin/scutil", "--nc", "list"], { timeout: 5000 })).out);
    return [...(primary ? [row("Used first", primary)] : []), ...addresses, row("DNS", getServers().join(", ") || "None"), ...vpns];
  },
  tell: (kind, item, before) => (kind === "changed" && (item.name === "DNS" || item.name === "Used first" || item.key.startsWith("vpn:")) ? `Network, ${item.name}: ${before!.value} is now ${item.value}` : null),
};
