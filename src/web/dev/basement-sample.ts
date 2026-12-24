// Pretend data for the basement in the mock server: a Mac on an ordinary day, give or take.
// Nothing here is read from the Mac.
import type { BasementSnapshot, Metrics, MetricsHistory, Range, SeriesId } from "../../shared/basement.ts";
import { measured } from "../lib/basement.ts";

const GB = 1e9, MB = 1e6, GIB = 1024 ** 3, MIB = 1024 ** 2;
const MINUTE = 60_000, HOUR = 60 * MINUTE, DAY = 24 * HOUR;

const base: Metrics = {
  at: 0,
  cpu: 0.18,
  load: [2.41, 2.88, 3.02],
  memory: { total: 16 * GIB, used: 11.6 * GIB, wired: 2.3 * GIB, compressed: 1.9 * GIB, cached: 3.1 * GIB, pressure: "normal" },
  swap: { used: 1.2 * GIB, growing: false },
  disk: { total: 494 * GB, free: 108 * GB },
  network: { down: 1.2 * MB, up: 0.1 * MB },
  gpu: 0.04,
  thermal: "nominal",
  self: 61 * MIB,
};

const SEED: Record<SeriesId, number> = { cpu: 1, memory: 2, swap: 3, disk: 4, network: 5, gpu: 6, thermal: 7, self: 8 };
/** Something wavy between -1 and 1, the same every time for the same moment. */
const wave = (series: SeriesId, at: number) => {
  const t = at / MINUTE, s = SEED[series];
  return Math.sin(s + t / 7) * 0.4 + Math.sin(s * 3 + t / 2.3) * 0.25 + Math.sin(s * 5 + t / 0.31) * 0.1 + Math.sin(s + t / 460) * 0.25;
};
const above = (n: number) => Math.max(0, n);

/** What the Mac is like at a moment, except the disk, which changes when something is swept. */
export function metricsAt(at: number, free = base.disk.free): Metrics {
  return {
    ...base,
    at,
    cpu: above(0.2 + 0.18 * wave("cpu", at)) + 0.02,
    memory: { ...base.memory, used: (11.4 + 1.1 * wave("memory", at)) * GIB },
    swap: { used: above(1.1 + 0.8 * wave("swap", at)) * GIB, growing: false },
    disk: { ...base.disk, free },
    network: { down: above(1 + 1.9 * wave("network", at)) * MB, up: (0.12 + 0.1 * wave("network", at + HOUR)) * MB },
    gpu: above(0.06 + 0.07 * wave("gpu", at)),
    self: (61 + 5 * wave("self", at)) * MIB,
  };
}

const SPANS: Record<Range, [span: number, step: number]> = {
  "5m": [5 * MINUTE, 2000], "1h": [HOUR, MINUTE], "24h": [DAY, 5 * MINUTE], "7d": [7 * DAY, 30 * MINUTE], "30d": [30 * DAY, 3 * HOUR], "90d": [90 * DAY, 6 * HOUR],
};
const UNITS: Record<SeriesId, MetricsHistory["unit"]> = { cpu: "share", memory: "bytes", swap: "bytes", disk: "bytes", network: "bytes/s", gpu: "share", thermal: "level", self: "bytes" };
export const isSeries = (id: string | null): id is SeriesId => id !== null && id in UNITS;
export const isRange = (id: string | null): id is Range => id !== null && id in SPANS;

/** The Mac slept for two hours last night, and the longer ranges show it. */
const asleep = (at: number, now: number) => at > now - 11 * HOUR && at < now - 9 * HOUR;

export function historyOf(series: SeriesId, range: Range, now: number, free?: number): MetricsHistory {
  const [span, step] = SPANS[range];
  const unit = UNITS[series];
  const points: MetricsHistory["points"] = [];
  for (let at = Math.ceil((now - span) / step) * step; at <= now; at += step) {
    if (asleep(at, now)) continue;
    // The disk slowly filled up.
    const value = series === "disk" ? (free ?? base.disk.free) + ((now - at) / DAY) * 0.6 * GB : measured(series, unit, metricsAt(at))!;
    const spread = step > MINUTE && series !== "disk" && unit !== "level" ? value * 0.2 : 0;
    points.push(spread ? { at, value, low: value - spread, high: unit === "share" ? Math.min(1, value + spread) : value + spread } : { at, value });
  }
  return { series, range, step, unit, points };
}

/** Everything, for companies that are really in the mock server. */
export function sample(now: number, floors: { id: string; name: string }[]): Omit<BasementSnapshot, "seq"> {
  const ago = (minutes: number) => now - minutes * MINUTE;
  const first = floors[0]?.name ?? "Night Market";
  const agents = { reason: `An agent of ${first}, working on card 9`, guardedId: "floor-0" };
  const itself = { reason: "compAIny itself", guardedId: "compainy" };
  const t3 = { reason: "T3 Code", guardedId: "t3" };
  const tunnel = { reason: "compAIny is reached through it", guardedId: "tailscale" };
  const program = { disk: 0, bundleId: null, idleHours: null, measured: true, protected: null, startedAt: ago(4000) };
  const app = { ...program, kind: "app" as const, parents: ["launchd"] };
  const daemon = { ...program, kind: "process" as const, parents: ["launchd"] };
  return {
    headline: "All normal · 108 GB free · pressure normal",
    health: "good",
    mode: "assist",
    paused: false,
    tech: { name: "Ozzie", state: "idle", doing: "Watching the racks", model: "claude-sonnet-5-6", usage: 0.22 },
    metrics: metricsAt(now),
    series: (Object.keys(UNITS) as SeriesId[]).map((series) => historyOf(series, "1h", now)),
    processes: [
      { ...daemon, pid: 49047, name: "compAIny", cpu: 0.031, memory: 61 * MIB, disk: 4 * 1024, energy: 1.2, path: "~/.bun/bin/bun", parents: ["start.sh", "launchd"], protected: itself },
      { ...daemon, pid: 51210, name: `Claude (${first}'s developer)`, cpu: 0.42, memory: 1.9 * GIB, disk: 220 * 1024, energy: 18, path: "…/claude-agent-sdk/claude", parents: ["compAIny", "start.sh", "launchd"], protected: agents },
      { ...daemon, pid: 51388, name: "cargo build", cpu: 3.1, memory: 2.6 * GIB, disk: 14 * MB, energy: 64, path: "~/.cargo/bin/cargo", parents: [`Claude (${first}'s developer)`, "compAIny", "launchd"], protected: { ...agents, reason: `A build of ${first}'s card 9` } },
      { ...app, pid: 812, name: "T3 Code", bundleId: "com.t3tools.t3code", cpu: 0.06, memory: 840 * MIB, energy: 3.4, path: "/Applications/T3 Code.app", protected: t3 },
      { ...app, pid: 1290, name: "Safari", bundleId: "com.apple.Safari", cpu: 0.02, memory: 1.1 * GIB, energy: 1.1, path: "/Applications/Safari.app", idleHours: 1 },
      { ...app, pid: 2201, name: "Spotify", bundleId: "com.spotify.client", cpu: 0.004, memory: 412 * MIB, energy: 0.4, path: "/Applications/Spotify.app", idleHours: 9 },
      { ...app, pid: 2244, name: "Steam", bundleId: "com.valvesoftware.steam", cpu: 0.008, memory: 690 * MIB, energy: 0.6, path: "/Applications/Steam.app", idleHours: 31 },
      { ...app, pid: 2310, name: "Discord", bundleId: "com.hnc.Discord", cpu: 0.012, memory: 520 * MIB, energy: 0.9, path: "/Applications/Discord.app", idleHours: 5 },
      { ...app, pid: 3302, name: "Blender", bundleId: "org.blenderfoundation.blender", cpu: 0, memory: 1.3 * GIB, energy: 0.2, path: "/Applications/Blender.app", idleHours: 26, protected: { reason: "A Claude session uses its MCP server", guardedId: "blender" } },
      { ...daemon, pid: 7712, name: "python3", cpu: 0.01, memory: 74 * MIB, energy: null, path: "/opt/homebrew/bin/python3", parents: ["zsh", "Terminal", "launchd"] },
      { ...daemon, pid: 640, name: "tailscaled", cpu: 0.002, memory: 38 * MIB, energy: 0.1, path: "/Applications/Tailscale.app/Contents/MacOS/tailscaled", protected: tunnel },
      { ...daemon, pid: 455, name: "WindowServer", kind: "system", cpu: 0.05, memory: 310 * MIB, energy: 2, path: "/System/Library/PrivateFrameworks/SkyLight.framework/Resources/WindowServer", protected: { reason: "Part of macOS", guardedId: "macos" } },
      { ...daemon, pid: 0, name: "System, not measured one by one", kind: "system", cpu: 0.08, memory: 2.4 * GIB, energy: null, path: null, parents: [], measured: false },
    ],
    volumes: [
      { name: "Macintosh HD (data)", mount: "/System/Volumes/Data", used: 375 * GB, total: 494 * GB, free: 108 * GB },
      { name: "System", mount: "/", used: 11 * GB, total: 494 * GB, free: 108 * GB },
    ],
    reclaimable: [
      {
        id: "app_leftovers", name: "The Sims 4 packs, from an app that's gone", bytes: 33 * GB, items: 4, sample: ["~/Documents/Electronic Arts/The Sims 4/Packs"], how: "Moves the ones you pick to the Trash, one by one", tier: "T2", pick: true, reportOnly: null, scannedAt: ago(38),
        choices: ["EP01 Get to Work", "EP04 Cats and Dogs", "EP05 Seasons", "GP09 Journey to Batuu"].map((name, i) => ({ id: `it_0000000${i}`, path: `~/Documents/Electronic Arts/The Sims 4/Packs/${name}`, bytes: [9.2, 8.7, 8.1, 7][i]! * GB, lastUsed: ago(60 * 24 * (200 + i * 31)) })),
      },
      {
        id: "steam_library", name: "Steam's game library", bytes: 11.8 * GB, items: 2, sample: ["~/Library/Application Support/Steam/steamapps"], how: "Moves the games you pick to the Trash", tier: "T2", pick: true, reportOnly: null, scannedAt: ago(38),
        choices: [{ id: "it_1000000a", path: "~/Library/Application Support/Steam/steamapps/common/Stardew Valley", bytes: 0.8 * GB, lastUsed: ago(60 * 40) }, { id: "it_1000000b", path: "~/Library/Application Support/Steam/steamapps/common/Hades", bytes: 11 * GB, lastUsed: null }],
      },
      { id: "jetbrains_caches", name: "JetBrains caches", bytes: 6 * GB, items: 3, sample: ["~/Library/Caches/JetBrains"], how: "Deletes them; they come back if needed", tier: "T1", pick: false, choices: [], reportOnly: null, scannedAt: ago(38) },
      { id: "homebrew_cache", name: "Homebrew's cache", bytes: 4.7 * GB, items: 211, sample: ["~/Library/Caches/Homebrew"], how: "Runs brew cleanup", tier: "T1", pick: false, choices: [], reportOnly: null, scannedAt: ago(38) },
      { id: "app_caches", name: "Spotify's cache", bytes: 1.5 * GB, items: 1, sample: ["~/Library/Caches/com.spotify.client"], how: "Deletes it; it comes back", tier: "T1", pick: false, choices: [], reportOnly: null, scannedAt: ago(38) },
      { id: "trash", name: "The Trash", bytes: 2.1 * GB, items: 17, sample: ["~/.Trash"], how: "", tier: "T3", pick: false, choices: [], reportOnly: "Yours to empty, in the Finder.", scannedAt: ago(38) },
    ],
    cage: [{ id: "3f1c9a52-7d10-4c5e-9f0b-2a6f7be0c111", name: "Adobe's update helper, from an app that's gone", from: "/Library/PrivilegedHelperTools/com.adobe.ARMDC.SMJobBlessHelper", at: ago(60 * 24 * 3), bytes: 3 * MB, root: true }],
    drawers: [
      { id: "hardware", name: "Hardware", unavailable: null, checkedAt: ago(50), rows: [
        { name: "Mac", value: "Mac mini (Mac14,12), M2 Pro" }, { name: "Cores", value: "10 (6 performance, 4 efficiency)" }, { name: "Memory", value: "16 GB" },
        { name: "Storage", value: "494 GB APFS, SMART verified" }, { name: "Displays", value: "One, 2560 × 1440" }, { name: "USB", value: "Foot pedal, keyboard, mouse" },
      ] },
      { id: "macos", name: "macOS", unavailable: null, checkedAt: ago(50), rows: [
        { name: "Version", value: "macOS 27.3 (26C62)" }, { name: "Updates", value: "None waiting" }, { name: "Up since", value: "3 days" }, { name: "Keeping it awake", value: "compAIny's builds, T3 Code" },
      ] },
      { id: "homebrew", name: "Homebrew", unavailable: null, checkedAt: ago(50), rows: [
        { name: "Formulae", value: "86 installed, 4 outdated", note: "osv-scanner, uv, freetype, openssl" }, { name: "Casks", value: "7 installed, 1 outdated", note: "tailscale" },
      ] },
      { id: "apps", name: "Apps", unavailable: null, checkedAt: ago(50), rows: [
        { name: "Installed", value: "64 apps, 48 GB" }, { name: "Unused for 90 days", value: "9 apps, 14 GB", note: "Steam, GarageBand, iMovie, Keynote, …" }, { name: "Not signed by a known team", value: "None" },
      ] },
      { id: "extensions", name: "Extensions", unavailable: null, checkedAt: ago(50), rows: [{ name: "System extensions", value: "Tailscale network extension" }, { name: "Kernel extensions", value: "None besides Apple's" }] },
      { id: "network", name: "Network", unavailable: null, checkedAt: ago(50), rows: [
        { name: "Ethernet", value: "Connected, 1 Gb/s" }, { name: "Tailscale", value: "Connected" }, { name: "DNS", value: "Tailscale, then the router" }, { name: "VPN", value: "None besides Tailscale" },
      ] },
      { id: "leftovers", name: "Leftovers", unavailable: null, checkedAt: ago(50), rows: [
        { name: "NordVPN helper", value: "Still running as root, app gone", bad: true }, { name: "EA Origin helper", value: "Listens on a socket any program can write to, app gone", bad: true }, { name: "App data of apps that are gone", value: "5 apps, 39 GB" },
      ] },
      { id: "mail", name: "Mail", unavailable: "Full Disk Access isn't given to bun, so the size of Mail and Messages can't be read.", checkedAt: ago(50), rows: [] },
    ],
    startup: [
      { id: "com.compainy.server", name: "com.compainy.server", kind: "launch_agent", program: "~/.compainy/start.sh", on: true, from: "owner", protected: itself, orphan: false, root: false, disabledHere: false },
      { id: "com.t3tools.t3code.service", name: "com.t3tools.t3code.service", kind: "launch_agent", program: "~/.t3/runtime/t3", on: true, from: "owner", protected: t3, orphan: false, root: false, disabledHere: false },
      { id: "local.file-server", name: "local.file-server", kind: "launch_agent", program: "~/.local/bin/file-server", on: true, from: "owner", protected: { reason: "A T3 project, file-server", guardedId: "fileserver" }, orphan: false, root: false, disabledHere: false },
      { id: "/Applications/Tailscale.app", name: "Tailscale", kind: "login_item", program: "/Applications/Tailscale.app", on: true, from: "app", protected: tunnel, orphan: false, root: false, disabledHere: false },
      { id: "/Applications/Spotify.app", name: "Spotify", kind: "login_item", program: "/Applications/Spotify.app", on: true, from: "app", protected: null, orphan: false, root: false, disabledHere: false },
      { id: "com.valvesoftware.steamclean", name: "Steam helper", kind: "launch_agent", program: "~/Library/Application Support/Steam/SteamApps/steamclean", on: true, from: "app", protected: null, orphan: false, root: false, disabledHere: false },
      { id: "com.google.keystone.agent", name: "Google's updater", kind: "background_item", program: "~/Library/Google/GoogleSoftwareUpdate", on: true, from: "app", protected: null, orphan: false, root: false, disabledHere: false },
      { id: "com.nordvpn.macos.helper", name: "com.nordvpn.macos.helper", kind: "launch_daemon", program: "/Library/PrivilegedHelperTools/com.nordvpn.macos.helper", on: true, from: "gone_app", protected: null, orphan: true, root: true, disabledHere: false },
      { id: "com.ea.origin.ESHelper", name: "com.ea.origin.ESHelper", kind: "launch_daemon", program: "/Library/PrivilegedHelperTools/com.ea.origin.ESHelper", on: true, from: "gone_app", protected: null, orphan: true, root: true, disabledHere: false },
      { id: "com.adobe.ARMDC.Communicator", name: "com.adobe.ARMDC.Communicator", kind: "launch_agent", program: null, on: false, from: "gone_app", protected: null, orphan: true, root: false, disabledHere: true },
    ],
    locks: [
      { id: "sip", name: "System Integrity Protection", locked: true, what: "Keeps even admin programs away from macOS's own files.", sinceFirstSeen: true },
      { id: "gatekeeper", name: "Gatekeeper", locked: true, what: "Checks apps before they open for the first time.", sinceFirstSeen: true },
      { id: "filevault", name: "FileVault", locked: false, what: "Off: anyone who takes the Mac's disk can read it.", sinceFirstSeen: true },
      { id: "firewall", name: "Firewall", locked: false, what: "Off: programs that listen on every address can be reached from your network.", sinceFirstSeen: true },
      { id: "autologin", name: "Log in by itself", locked: false, what: "On, so the Mac starts compAIny after a power cut. Anyone at the keyboard is you.", sinceFirstSeen: true },
      { id: "updates", name: "Security updates", locked: null, what: "macOS didn't say whether they install by themselves.", sinceFirstSeen: true },
    ],
    ports: [
      { port: 4600, address: "127.0.0.1", pid: 49047, program: "compAIny", open: false, protected: itself },
      { port: 443, address: "100.101.102.103", pid: 640, program: "tailscaled (compAIny, file-server)", open: false, protected: tunnel },
      { port: 3773, address: "127.0.0.1", pid: 812, program: "T3 Code", open: false, protected: t3 },
      { port: 8443, address: "127.0.0.1", pid: 7712, program: "python3", open: false, protected: null },
      { port: 5000, address: "*", pid: 610, program: "ControlCenter (AirPlay)", open: true, protected: null },
      { port: 7000, address: "*", pid: 610, program: "ControlCenter (AirPlay)", open: true, protected: null },
      { port: 49152, address: "*", pid: 588, program: "rapportd", open: true, protected: null },
    ],
    guarded: [
      ...floors.map(({ id, name }, i) => ({ id: `floor-${i}`, name, to: "floor" as const, why: "A compAIny floor: its checkout, worktrees and the builds of its agents", companyId: id, manual: false })),
      { id: "compainy", name: "compAIny", to: "service", why: "The building itself: its server, its data and its agents", manual: false },
      { id: "t3", name: "T3 Code", to: "t3", why: "Everything under ~/.t3: projects, worktrees, the runtime", manual: false },
      { id: "fileserver", name: "file-server", to: "service", why: "A T3 project with a launch agent of its own", manual: false },
      { id: "tailscale", name: "Tailscale", to: "service", why: "compAIny and file-server are reached through it", manual: false },
      { id: "blender", name: "Blender", to: "process", why: "A Claude session uses its MCP server right now", manual: false },
      { id: "macos", name: "Finder, Dock, WindowServer and friends", to: "mac", why: "macOS needs them", manual: false },
      { id: "photos", name: "Photos of the family", to: "mac", why: "You added it: ~/Pictures/Family", manual: true },
    ],
    suggested: [{ id: "pedal", name: "foot-pedal-driver's helper", why: "Its name matches the project's build, but nothing proves it. Is it yours?" }],
    refusals: [
      { id: "r1", at: ago(60 * 13), what: "Quit cargo build (2.6 GB)", why: `A build of ${first}'s card 9`, request: { action: "process_signal", params: { pid: 51388, startedAt: program.startedAt, sig: "TERM" } } },
      { id: "r2", at: ago(60 * 5), what: "Turn off FileVault's reminder", why: "Security settings are never changed from here" },
    ],
    rules: [
      { id: "rule1", text: "Clean Homebrew's cache when it's over 5 GB", action: "storage_clean", scope: "storage: Homebrew's cache", until: null, on: true, proposed: false, madeVia: "basement" },
      { id: "rule2", text: "Quit Spotify after 8 hours without being used", action: "app_quit", scope: "quit: com.spotify.client", until: now + 14 * DAY, on: true, proposed: false, madeVia: "discord" },
      { id: "rule3", text: "Quit Steam whenever it's been idle for a day", action: "app_quit", scope: "quit: com.valvesoftware.steam", until: null, on: false, proposed: true, madeVia: "tech" },
    ],
    orders: [
      {
        id: "order-1", title: "Quit 3 idle apps", why: "Memory has been above 70% all afternoon, and these haven't been used for hours.", tier: "T1", state: "pending",
        items: [
          { id: "i0", action: "app_quit", text: "Quit Steam", detail: "Idle for 31 hours, com.valvesoftware.steam", tier: "T1", frees: 690 * MIB, localOnly: false, admin: false, result: null },
          { id: "i1", action: "app_quit", text: "Quit Spotify", detail: "Idle for 9 hours, not playing, com.spotify.client", tier: "T1", frees: 412 * MIB, localOnly: false, admin: false, result: null },
          { id: "i2", action: "app_quit", text: "Quit Discord", detail: "Idle for 5 hours. It keeps drafts in memory, so this first time needs you", tier: "T1", frees: 520 * MIB, localOnly: false, admin: false, result: null },
        ],
        localOnly: false, admin: false, undo: "Each app can be opened again from the logbook for a day", proposedBy: "autopilot", at: ago(9), expiresAt: now + 24 * MINUTE, answeredBy: null, rev: 1,
      },
      {
        id: "order-2", title: "Put the NordVPN helper in the cage", why: "It still runs as root, but NordVPN was uninstalled in October. Nothing on this Mac uses it.", tier: "T2", state: "pending",
        items: [{ id: "i0", action: "daemon_remove", text: "Stop com.nordvpn.macos.helper and move it and its plist into the cage", detail: "launchctl bootout system/com.nordvpn.macos.helper, then two files to /Library/Application Support/compAIny/cage", tier: "T2", frees: null, localOnly: true, admin: true, result: null }],
        localOnly: true, admin: true, undo: "It can come out of the cage again, with your password", proposedBy: "tech", at: ago(6), expiresAt: now + 30 * MINUTE, answeredBy: null, rev: 1,
      },
      {
        id: "order-0", title: "Clean Homebrew's cache", why: "", tier: "T1", state: "done",
        items: [{ id: "i0", action: "storage_clean", text: "Clean Homebrew's cache", detail: "brew cleanup", tier: "T1", frees: 5 * GB, localOnly: false, admin: false, result: "5.1 GB freed, measured" }],
        localOnly: false, admin: false, undo: "It comes back by itself", proposedBy: "tech", at: ago(98), expiresAt: ago(68), answeredBy: "discord", rev: 3,
      },
    ],
    happenings: [
      { id: "h1", at: ago(101), who: "you", via: "basement", kind: "said", text: "Why is my disk so full?", result: null },
      { id: "h2", at: ago(101), who: "tech", via: "tech", kind: "tool", text: "storage_reclaimable", result: "62 GB across 6 kinds" },
      { id: "h3", at: ago(101), who: "tech", via: "tech", kind: "tool", text: "inventory leftovers", result: "5 apps that are gone left 39 GB" },
      { id: "h4", at: ago(100), who: "tech", via: "tech", kind: "said", text: "Mostly games: The Sims 4 packs (33 GB) and Steam (12 GB).", result: null },
      { id: "h5", at: ago(98), who: "you", via: "discord", kind: "done", text: "Homebrew's cache cleaned", result: "5.1 GB freed, measured" },
      { id: "h6", at: ago(9), who: "basement", via: "autopilot", kind: "order", text: "Proposed: quit 3 idle apps", result: "waiting for you" },
      { id: "h7", at: ago(6), who: "tech", via: "tech", kind: "order", text: "Proposed: put the NordVPN helper in the cage", result: "waiting for you, here only" },
      { id: "h8", at: ago(5), who: "you", via: "discord", kind: "refused", text: "Approve the NordVPN helper, from Discord", result: "Refused: only here, with your password" },
    ],
    chat: [
      { id: "c1", at: ago(101), from: "you", text: "Why is my disk so full?", via: "basement" },
      { id: "c2", at: ago(100), from: "tech", text: "Mostly games you don't have any more. The Sims 4 left **33 GB** of packs behind, and Steam's library is 12 GB. Homebrew's cache is another 5 GB, and that one comes back by itself if needed. Want me to start with Homebrew?", via: null },
      { id: "c3", at: ago(99), from: "you", text: "yes do homebrew", via: "discord" },
      { id: "c4", at: ago(98), from: "tech", text: "Done: 5.1 GB freed. I measured it before and after. The games are bigger, but you should pick those yourself: they're in the junk corner.", via: null },
    ],
    audit: [
      { id: "a8", at: ago(5), tool: "daemon_remove", tier: "T2", what: "Answer to the NordVPN work order", decision: "refused", by: "discord", result: "Only in the basement", undo: null, undone: false },
      { id: "a7", at: ago(6), tool: "propose", tier: "T0", what: "Put com.nordvpn.macos.helper in the cage", decision: "read", by: "tech", result: "Proposed, waiting for you", undo: null, undone: false },
      { id: "a6", at: ago(98), tool: "storage_clean", tier: "T1", what: "Clean Homebrew's cache", decision: "approved", by: "discord", result: "5.1 GB freed", undo: null, undone: false },
      { id: "a5", at: ago(101), tool: "inventory", tier: "T0", what: "Leftovers", decision: "read", by: "tech", result: "5 entries", undo: null, undone: false },
      { id: "a4", at: ago(101), tool: "storage_reclaimable", tier: "T0", what: "All kinds of storage", decision: "read", by: "tech", result: "62 GB", undo: null, undone: false },
      { id: "a3", at: ago(60 * 15), tool: "app_quit", tier: "T1", what: "Quit Spotify", decision: "allowed", by: "rule", result: "Quit, 398 MB freed", undo: { label: "Open Spotify again", until: now + 9 * HOUR }, undone: false },
      { id: "a2", at: ago(60 * 24 * 2), tool: "startup_disable", tier: "T2", what: "Turn off com.adobe.ARMDC.Communicator", decision: "approved", by: "basement", result: "It won't start with the Mac", undo: { label: "Turn it on again", until: now + 88 * DAY }, undone: false },
    ],
    notebook: [
      { id: "n1", text: "The owner records music at night. Blender and Logic may look idle then, but aren't.", by: "tech", reviewed: false, at: ago(60 * 20) },
      { id: "n2", text: "Homebrew's cache grows by about 1 GB a week.", by: "tech", reviewed: true, at: ago(60 * 24 * 6) },
      { id: "n3", text: "Never suggest quitting T3 Code.", by: "you", reviewed: true, at: ago(60 * 24 * 9) },
    ],
    notices: [{ id: "no1", at: ago(130), level: "warn", text: "Swap grew to 3.8 GB while a build ran. It's back to normal." }],
    settings: { quietHours: "23:00-08:00", maxNoticesPerHour: 4, localOnlyLoopback: false, idleQuitHours: 8, model: "claude-sonnet-5-6", effort: "medium", dailyBudgetUsd: 5 },
    permissions: [
      { name: "Full Disk Access", granted: false, note: "Not given to bun on purpose: every bun program would get it. Mail and Messages sizes stay unknown." },
      { name: "Accessibility", granted: false, note: "Not needed: the tech doesn't press buttons in other apps." },
      { name: "Admin password", granted: false, note: "Never stored. You type it on a work order, for that one order." },
    ],
    discord: { channel: "tech-support", connected: true },
  };
}

/** A basement where nothing has happened yet, and little was measured. */
export function bare(now: number): Omit<BasementSnapshot, "seq"> {
  const full = sample(now, []);
  return {
    ...full,
    processes: [], reclaimable: [], cage: [], drawers: [], startup: [], locks: [], ports: [], guarded: [], suggested: [], refusals: [], rules: [], orders: [], happenings: [], chat: [], audit: [], notebook: [], notices: [],
    tech: { ...full.tech, usage: null }, discord: null, series: full.series.map((one) => ({ ...one, points: one.points.slice(-1) })),
  };
}
