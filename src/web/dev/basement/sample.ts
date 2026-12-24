// Pretend data for the basement mockup: this Mac as mac-commander saw it on 2026-12-21, give
// or take. Nothing here is read from the Mac. `live` makes the numbers move a little.
import { useSyncExternalStore } from "react";

export type Pressure = "normal" | "warn" | "critical";
export type Thermal = "nominal" | "fair" | "serious" | "critical";
/** What the tech is doing. */
export type TechState = "idle" | "thinking" | "acting" | "waiting";
export type Mode = "observe" | "assist" | "autopilot";
export type Tier = "T0" | "T1" | "T2" | "T3";

const GB = 1024 ** 3, MB = 1024 ** 2;
export const bytes = (n: number) =>
  n >= GB * 10 ? `${Math.round(n / GB)} GB` : n >= GB ? `${(n / GB).toFixed(1)} GB` : n >= MB ? `${Math.round(n / MB)} MB` : `${Math.round(n / 1024)} KB`;
export const rate = (n: number) => (n >= MB ? `${(n / MB).toFixed(1)} MB/s` : `${Math.round(n / 1024)} KB/s`);
export const percent = (share: number) => `${Math.round(share * 100)}%`;

export interface Metrics {
  /** 0 to 1, all cores together. */
  cpu: number;
  load: [number, number, number];
  memory: { total: number; used: number; wired: number; compressed: number; cached: number; pressure: Pressure };
  swap: { used: number; growing: boolean };
  disk: { total: number; free: number };
  network: { down: number; up: number };
  gpu: number;
  thermal: Thermal;
  /** compAIny's own memory, which is where the basement runs now. */
  self: number;
}

export interface Series {
  id: "cpu" | "memory" | "swap" | "disk" | "network" | "gpu" | "thermal" | "self";
  name: string;
  /** What the room shows it with. */
  where: string;
  unit: string;
  /** The last hour, one point a minute, from 0 to 1 of `top`. */
  points: number[];
  top: number;
}

export interface Process {
  pid: number;
  name: string;
  kind: "app" | "process" | "system";
  cpu: number;
  memory: number;
  /** Disk, per second. */
  disk: number;
  energy: number;
  path: string;
  /** From the process up to launchd. */
  parents: string[];
  /** Why it can't be quit, if it can't. */
  protected?: string;
  /** Hasn't been in front for this many hours. */
  idle?: number;
}

export interface Reclaimable {
  id: string;
  name: string;
  bytes: number;
  items: number;
  sample: string[];
  /** What cleaning does. */
  how: string;
  tier: Tier;
  /** Each item has to be chosen. */
  pick?: boolean;
}

export interface Stowed {
  id: string;
  name: string;
  from: string;
  when: string;
  bytes: number;
  /** In the root-owned cage, so putting it back needs the admin password. */
  root: boolean;
}

export interface Drawer {
  id: string;
  name: string;
  rows: { name: string; value: string; note?: string; bad?: boolean }[];
}

export interface StartupItem {
  id: string;
  name: string;
  kind: "Launch agent" | "Launch daemon" | "Login item" | "Background item";
  program: string;
  on: boolean;
  /** Who made it. */
  from: "Apple" | "You" | "An app" | "Gone app";
  protected?: string;
  /** Its program is missing, or its app is uninstalled. */
  orphan?: boolean;
  root?: boolean;
}

export interface Lock {
  id: string;
  name: string;
  locked: boolean;
  what: string;
}

export interface Port {
  port: number;
  address: string;
  program: string;
  /** Reachable from other computers. */
  open: boolean;
  protected?: string;
}

export interface Guarded {
  id: string;
  name: string;
  /** Where the cable goes. */
  to: "floor" | "t3" | "service" | "process" | "mac";
  why: string;
  /** For a compAIny floor, its company. */
  floor?: string;
}

export interface Rule {
  id: string;
  text: string;
  scope: string;
  until: string | null;
  on: boolean;
  /** Proposed by the tech, waiting for the owner. */
  proposed?: boolean;
}

export interface WorkOrder {
  id: string;
  title: string;
  why: string;
  tier: Tier;
  items: { id: string; text: string; detail: string; frees?: number }[];
  /** Can be answered here only, never on Discord. */
  localOnly: boolean;
  /** Needs the admin password. */
  admin: boolean;
  undo: string;
  /** Minutes. */
  expires: number;
}

export interface Happening {
  id: string;
  at: string;
  who: "tech" | "you" | "basement" | "discord";
  kind: "tool" | "said" | "order" | "done" | "refused";
  text: string;
  result?: string;
}

export interface Said {
  id: string;
  from: "you" | "tech";
  text: string;
  at: string;
  /** Where the owner wrote it. The conversation is the same on Discord. */
  via?: "basement" | "discord";
}

export interface AuditRow {
  id: string;
  at: string;
  tool: string;
  tier: Tier;
  what: string;
  decision: "allowed" | "approved" | "denied" | "refused" | "read";
  by: string;
  result: string;
  undo?: string;
}

export interface Basement {
  headline: string;
  health: "good" | "warn" | "bad";
  mode: Mode;
  paused: boolean;
  tech: { name: string; state: TechState; doing: string; usage: number };
  metrics: Metrics;
  series: Series[];
  processes: Process[];
  volumes: { name: string; used: number; total: number }[];
  reclaimable: Reclaimable[];
  cage: Stowed[];
  drawers: Drawer[];
  startup: StartupItem[];
  locks: Lock[];
  ports: Port[];
  guarded: Guarded[];
  suggested: { id: string; name: string; why: string }[];
  refusals: { id: string; at: string; what: string; why: string }[];
  rules: Rule[];
  orders: WorkOrder[];
  happenings: Happening[];
  chat: Said[];
  audit: AuditRow[];
  settings: { quiet: string; discord: string; model: string; permissions: { name: string; granted: boolean; note: string }[] };
}

/** Something wavy that ends at `last`. */
function wave(seed: number, middle: number, swing: number, last: number, n = 60): number[] {
  const points = Array.from({ length: n }, (_, i) => {
    const t = i / n;
    return Math.min(1, Math.max(0, middle + swing * (Math.sin(seed + t * 9) * 0.6 + Math.sin(seed * 3 + t * 23) * 0.4)));
  });
  points[n - 1] = last;
  return points;
}

const metrics: Metrics = {
  cpu: 0.18,
  load: [2.41, 2.88, 3.02],
  memory: { total: 16 * GB, used: 11.6 * GB, wired: 2.3 * GB, compressed: 1.9 * GB, cached: 3.1 * GB, pressure: "normal" },
  swap: { used: 1.2 * GB, growing: false },
  disk: { total: 460 * GB, free: 100 * GB },
  network: { down: 1.2 * MB, up: 0.1 * MB },
  gpu: 0.04,
  thermal: "nominal",
  self: 61 * MB,
};

export const sample: Basement = {
  headline: "All normal · 100 GB free · pressure normal",
  health: "good",
  mode: "assist",
  paused: false,
  tech: { name: "Ozzie", state: "idle", doing: "Watching the racks", usage: 0.22 },
  metrics,
  series: [
    { id: "cpu", name: "CPU", where: "The lights on the racks", unit: "%", points: wave(1, 0.2, 0.12, 0.18), top: 100 },
    { id: "memory", name: "Memory", where: "The water tank", unit: "GB", points: wave(2, 0.7, 0.06, 0.72), top: 16 },
    { id: "swap", name: "Swap", where: "The bucket under the tank", unit: "GB", points: wave(3, 0.15, 0.05, 0.15), top: 8 },
    { id: "disk", name: "Disk free", where: "The shelves of boxes", unit: "GB", points: wave(4, 0.22, 0.01, 0.217), top: 460 },
    { id: "network", name: "Network", where: "The tube along the ceiling", unit: "MB/s", points: wave(5, 0.2, 0.18, 0.24), top: 5 },
    { id: "gpu", name: "GPU", where: "The fan in the last rack", unit: "%", points: wave(6, 0.06, 0.05, 0.04), top: 100 },
    { id: "thermal", name: "Heat", where: "The thermometer by the air conditioner", unit: "", points: wave(7, 0.1, 0.03, 0.1), top: 4 },
    { id: "self", name: "compAIny itself", where: "The little server under the tech's desk", unit: "MB", points: wave(8, 0.5, 0.04, 0.5), top: 120 },
  ],
  processes: [
    { pid: 49047, name: "compAIny", kind: "process", cpu: 0.031, memory: 61 * MB, disk: 4 * 1024, energy: 1.2, path: "~/.bun/bin/bun", parents: ["start.sh", "launchd"], protected: "compAIny itself" },
    { pid: 51210, name: "Claude (Kitty's developer)", kind: "process", cpu: 0.42, memory: 1.9 * GB, disk: 220 * 1024, energy: 18, path: "…/claude-agent-sdk/claude", parents: ["compAIny", "start.sh", "launchd"], protected: "An agent of Kitty, working on card 9" },
    { pid: 51388, name: "cargo build", kind: "process", cpu: 3.1, memory: 2.6 * GB, disk: 14 * MB, energy: 64, path: "~/.cargo/bin/cargo", parents: ["Claude (Kitty's developer)", "compAIny", "launchd"], protected: "A build of Kitty's card 9" },
    { pid: 812, name: "T3 Code", kind: "app", cpu: 0.06, memory: 840 * MB, disk: 0, energy: 3.4, path: "/Applications/T3 Code.app", parents: ["launchd"], protected: "T3 Code" },
    { pid: 1290, name: "Safari", kind: "app", cpu: 0.02, memory: 1.1 * GB, disk: 0, energy: 1.1, path: "/Applications/Safari.app", parents: ["launchd"], idle: 1 },
    { pid: 2201, name: "Spotify", kind: "app", cpu: 0.004, memory: 412 * MB, disk: 0, energy: 0.4, path: "/Applications/Spotify.app", parents: ["launchd"], idle: 9 },
    { pid: 2244, name: "Steam", kind: "app", cpu: 0.008, memory: 690 * MB, disk: 0, energy: 0.6, path: "/Applications/Steam.app", parents: ["launchd"], idle: 31 },
    { pid: 2310, name: "Discord", kind: "app", cpu: 0.012, memory: 520 * MB, disk: 0, energy: 0.9, path: "/Applications/Discord.app", parents: ["launchd"], idle: 5 },
    { pid: 3302, name: "Blender", kind: "app", cpu: 0.0, memory: 1.3 * GB, disk: 0, energy: 0.2, path: "/Applications/Blender.app", parents: ["launchd"], idle: 26, protected: "A Claude session uses its MCP server" },
    { pid: 640, name: "tailscaled", kind: "process", cpu: 0.002, memory: 38 * MB, disk: 0, energy: 0.1, path: "/Applications/Tailscale.app/…/tailscaled", parents: ["launchd"], protected: "compAIny is reached through it" },
    { pid: 455, name: "WindowServer", kind: "system", cpu: 0.05, memory: 310 * MB, disk: 0, energy: 2.0, path: "/System/Library/…/WindowServer", parents: ["launchd"], protected: "Part of macOS" },
    { pid: 0, name: "System, not measured one by one", kind: "system", cpu: 0.08, memory: 2.4 * GB, disk: 0, energy: 0, path: "Root and system processes", parents: [] },
  ],
  volumes: [
    { name: "Macintosh HD (data)", used: 349 * GB, total: 460 * GB },
    { name: "System", used: 11 * GB, total: 460 * GB },
  ],
  reclaimable: [
    { id: "sims", name: "The Sims 4 packs, from an app that's gone", bytes: 31 * GB, items: 112, sample: ["~/Documents/Electronic Arts/The Sims 4/Packs"], how: "Moves them to the Trash, one by one", tier: "T2", pick: true },
    { id: "steam", name: "Steam's game library", bytes: 11 * GB, items: 4, sample: ["~/Library/Application Support/Steam/steamapps"], how: "Moves the games you pick to the Trash", tier: "T2", pick: true },
    { id: "jetbrains", name: "JetBrains caches", bytes: 5.6 * GB, items: 3, sample: ["~/Library/Caches/JetBrains"], how: "Deletes them; they come back if needed", tier: "T1" },
    { id: "brew", name: "Homebrew's cache", bytes: 4.7 * GB, items: 211, sample: ["~/Library/Caches/Homebrew"], how: "Runs brew cleanup", tier: "T1" },
    { id: "spotify", name: "Spotify's cache", bytes: 1.5 * GB, items: 1, sample: ["~/Library/Caches/com.spotify.client"], how: "Deletes it; it comes back", tier: "T1" },
    { id: "firefox", name: "Firefox's cache, from an app that's gone", bytes: 1.0 * GB, items: 1, sample: ["~/Library/Caches/Firefox"], how: "Moves it to the Trash", tier: "T2" },
    { id: "installers", name: "Old installers in Downloads", bytes: 2.3 * GB, items: 6, sample: ["~/Downloads/Blender-4.dmg", "~/Downloads/Steam.dmg"], how: "Moves them to the Trash", tier: "T2", pick: true },
  ],
  cage: [
    { id: "nord", name: "NordVPN's helper, from an app that's gone", from: "/Library/PrivilegedHelperTools/com.nordvpn.macos.helper", when: "not yet", bytes: 6 * MB, root: true },
  ],
  drawers: [
    { id: "hardware", name: "Hardware", rows: [
      { name: "Mac", value: "Mac mini (Mac14,12), M2 Pro" }, { name: "Cores", value: "10 (6 performance, 4 efficiency)" }, { name: "Memory", value: "16 GB" },
      { name: "Storage", value: "460 GB APFS, SMART verified" }, { name: "Displays", value: "One, 2560 × 1440" }, { name: "USB", value: "Foot pedal, keyboard, mouse" },
    ] },
    { id: "macos", name: "macOS", rows: [
      { name: "Version", value: "macOS 27.3 (26C62)" }, { name: "Updates", value: "None waiting" }, { name: "Up since", value: "3 days" }, { name: "Keeping it awake", value: "compAIny's builds, T3 Code" },
    ] },
    { id: "brew", name: "Homebrew", rows: [
      { name: "Formulae", value: "86 installed, 4 outdated", note: "osv-scanner, uv, freetype, openssl" }, { name: "Casks", value: "7 installed, 1 outdated", note: "tailscale" },
    ] },
    { id: "apps", name: "Apps", rows: [
      { name: "Installed", value: "64 apps, 48 GB" }, { name: "Unused for 90 days", value: "9 apps, 14 GB", note: "Steam, GarageBand, iMovie, Keynote, …" }, { name: "Not signed by a known team", value: "None" },
    ] },
    { id: "extensions", name: "Extensions", rows: [
      { name: "System extensions", value: "Tailscale network extension" }, { name: "Kernel extensions", value: "None besides Apple's" },
    ] },
    { id: "network", name: "Network", rows: [
      { name: "Ethernet", value: "Connected, 1 Gb/s" }, { name: "Tailscale", value: "Connected, jacobs-mac-mini-3" }, { name: "DNS", value: "Tailscale, then the router" }, { name: "VPN", value: "None besides Tailscale" },
    ] },
    { id: "leftovers", name: "Leftovers", rows: [
      { name: "NordVPN helper", value: "Still running as root, app gone", bad: true }, { name: "EA Origin helper", value: "Listens on a socket any program can write to, app gone", bad: true }, { name: "App data of apps that are gone", value: "5 apps, 39 GB" },
    ] },
    { id: "changes", name: "What changed", rows: [
      { name: "Today, 09:12", value: "New listening port: bun on 127.0.0.1:4700" }, { name: "Yesterday, 22:54", value: "compAIny restarted" }, { name: "Dec 22", value: "App installed: Blender 5.1" }, { name: "Dec 21", value: "New launch agent: com.compainy.server" },
    ] },
  ],
  startup: [
    { id: "compainy", name: "com.compainy.server", kind: "Launch agent", program: "~/.compainy/start.sh", on: true, from: "You", protected: "compAIny itself" },
    { id: "t3", name: "com.t3tools.t3code.service", kind: "Launch agent", program: "~/.t3/runtime/t3", on: true, from: "You", protected: "T3 Code" },
    { id: "fileserver", name: "local.file-server", kind: "Launch agent", program: "~/.local/bin/file-server", on: true, from: "You", protected: "A T3 project, file-server" },
    { id: "tailscale", name: "Tailscale", kind: "Login item", program: "/Applications/Tailscale.app", on: true, from: "An app", protected: "compAIny is reached through it" },
    { id: "spotify", name: "Spotify", kind: "Login item", program: "/Applications/Spotify.app", on: true, from: "An app" },
    { id: "steam", name: "Steam helper", kind: "Launch agent", program: "~/Library/Application Support/Steam/…/steam_osx", on: true, from: "An app" },
    { id: "nord", name: "com.nordvpn.macos.helper", kind: "Launch daemon", program: "/Library/PrivilegedHelperTools/com.nordvpn.macos.helper", on: true, from: "Gone app", orphan: true, root: true },
    { id: "ea", name: "com.ea.origin.ESHelper", kind: "Launch daemon", program: "/Library/PrivilegedHelperTools/com.ea.origin.ESHelper", on: true, from: "Gone app", orphan: true, root: true },
    { id: "adobe", name: "com.adobe.ARMDC.Communicator", kind: "Launch agent", program: "missing", on: false, from: "Gone app", orphan: true },
  ],
  locks: [
    { id: "sip", name: "System Integrity Protection", locked: true, what: "Keeps even admin programs away from macOS's own files." },
    { id: "gatekeeper", name: "Gatekeeper", locked: true, what: "Checks apps before they open for the first time." },
    { id: "filevault", name: "FileVault", locked: false, what: "Off: anyone who takes the Mac's disk can read it. The tech never changes this; it's yours to turn on in System Settings." },
    { id: "firewall", name: "Firewall", locked: false, what: "Off: programs that listen on every address can be reached from your network." },
    { id: "autologin", name: "Log in by itself", locked: false, what: "On, so the Mac starts compAIny after a power cut. Anyone at the keyboard is you." },
  ],
  ports: [
    { port: 4600, address: "127.0.0.1", program: "compAIny", open: false, protected: "compAIny itself" },
    { port: 443, address: "Tailscale", program: "tailscaled (compAIny, file-server)", open: false, protected: "compAIny is reached through it" },
    { port: 3773, address: "127.0.0.1", program: "T3 Code", open: false, protected: "T3 Code" },
    { port: 8443, address: "127.0.0.1", program: "python3 (Kitty in a browser)", open: false },
    { port: 5000, address: "every address", program: "ControlCenter (AirPlay)", open: true },
    { port: 7000, address: "every address", program: "ControlCenter (AirPlay)", open: true },
    { port: 49152, address: "every address", program: "rapportd", open: true },
  ],
  guarded: [
    { id: "kitty", name: "Kitty", to: "floor", why: "A compAIny floor: its checkout, worktrees and the builds of its agents", floor: "Kitty" },
    { id: "compainy", name: "compAIny", to: "service", why: "The building itself: its server, its data and its agents" },
    { id: "t3", name: "T3 Code", to: "t3", why: "Everything under ~/.t3: projects, worktrees, the runtime" },
    { id: "fileserver", name: "file-server", to: "service", why: "A T3 project with a launch agent of its own" },
    { id: "tailscale", name: "Tailscale", to: "service", why: "compAIny and file-server are reached through it" },
    { id: "blender", name: "Blender", to: "process", why: "A Claude session uses its MCP server right now" },
    { id: "macos", name: "Finder, Dock, WindowServer and friends", to: "mac", why: "macOS needs them" },
  ],
  suggested: [{ id: "pedal", name: "foot-pedal-driver's helper", why: "Its name matches the project's build, but nothing proves it. Is it yours?" }],
  refusals: [{ id: "r1", at: "Yesterday, 23:40", what: "Quit cargo build (2.6 GB)", why: "A build of Kitty's card 9" }],
  rules: [
    { id: "rule1", text: "Clean Homebrew's cache when it's over 5 GB", scope: "storage: Homebrew cache", until: null, on: true },
    { id: "rule2", text: "Quit Spotify after 8 hours without being used", scope: "quit: com.spotify.client", until: "Jan 7", on: true },
    { id: "rule3", text: "Quit Steam whenever it's been idle for a day", scope: "quit: com.valvesoftware.steam", until: null, on: false, proposed: true },
  ],
  orders: [
    {
      id: "apr1", title: "Quit 3 idle apps · frees ≈ 1.6 GB", why: "Memory has been above 70% all afternoon, and these haven't been used for hours.", tier: "T1",
      items: [
        { id: "i0", text: "Quit Steam", detail: "Idle for 31 hours, 690 MB", frees: 690 * MB },
        { id: "i1", text: "Quit Spotify", detail: "Idle for 9 hours, 412 MB, not playing", frees: 412 * MB },
        { id: "i2", text: "Quit Discord", detail: "Idle for 5 hours, 520 MB. It keeps drafts in memory, so this first time needs you", frees: 520 * MB },
      ],
      localOnly: false, admin: false, undo: "Each app can be opened again from the logbook for a day", expires: 24,
    },
    {
      id: "apr2", title: "Put the NordVPN helper in the cage", why: "It still runs as root, but NordVPN was uninstalled in October. Nothing on this Mac uses it.", tier: "T2",
      items: [{ id: "i0", text: "Stop com.nordvpn.macos.helper and move it and its plist into the cage", detail: "launchctl bootout system/com.nordvpn.macos.helper, then two files to /Library/Application Support/compAIny/cage" }],
      localOnly: true, admin: true, undo: "It can come out of the cage again, with your password", expires: 30,
    },
  ],
  happenings: [
    { id: "h1", at: "09:41", who: "you", kind: "said", text: "Why is my disk so full?" },
    { id: "h2", at: "09:41", who: "tech", kind: "tool", text: "storage_reclaimable", result: "57 GB across 7 kinds" },
    { id: "h3", at: "09:41", who: "tech", kind: "tool", text: "inventory leftovers", result: "5 apps that are gone left 39 GB" },
    { id: "h4", at: "09:42", who: "tech", kind: "said", text: "Mostly games: The Sims 4 packs (31 GB) and Steam (11 GB)." },
    { id: "h5", at: "09:43", who: "you", kind: "done", text: "Homebrew's cache cleaned", result: "4.7 GB freed, measured" },
    { id: "h6", at: "11:02", who: "basement", kind: "order", text: "Proposed: quit 3 idle apps", result: "waiting for you" },
    { id: "h7", at: "11:05", who: "tech", kind: "order", text: "Proposed: put the NordVPN helper in the cage", result: "waiting for you, here only" },
    { id: "h8", at: "11:06", who: "discord", kind: "refused", text: "Approve the NordVPN helper, from Discord", result: "Refused: only here, with your password" },
  ],
  chat: [
    { id: "c1", from: "you", text: "Why is my disk so full?", at: "09:41", via: "basement" },
    { id: "c2", from: "tech", text: "Mostly games you don't have any more. The Sims 4 left 31 GB of packs behind, and Steam's library is 11 GB. Homebrew's cache is another 4.7 GB, and that one comes back by itself if needed. Want me to start with Homebrew?", at: "09:42" },
    { id: "c3", from: "you", text: "yes do homebrew", at: "09:43", via: "discord" },
    { id: "c4", from: "tech", text: "Done: 4.7 GB freed. I measured it before and after. The games are bigger, but you should pick those yourself: they're in the junk corner.", at: "09:43" },
  ],
  audit: [
    { id: "a6", at: "11:06", tool: "approval", tier: "T2", what: "Answer to the NordVPN work order, from Discord", decision: "refused", by: "you on Discord", result: "Only in the basement" },
    { id: "a5", at: "11:05", tool: "privileged.bootout", tier: "T2", what: "com.nordvpn.macos.helper", decision: "read", by: "the tech", result: "Proposed, waiting for you" },
    { id: "a4", at: "09:43", tool: "storage_clean", tier: "T1", what: "Homebrew cache (brew cleanup)", decision: "approved", by: "you on Discord", result: "4.7 GB freed", undo: "Can't be undone, but it comes back by itself" },
    { id: "a3", at: "09:41", tool: "inventory", tier: "T0", what: "leftovers", decision: "read", by: "the tech", result: "5 entries" },
    { id: "a2", at: "09:41", tool: "storage_reclaimable", tier: "T0", what: "all kinds", decision: "read", by: "the tech", result: "57 GB" },
    { id: "a1", at: "Yesterday", tool: "app.quit", tier: "T1", what: "Spotify", decision: "allowed", by: "a rule: Quit Spotify after 8 hours", result: "Quit", undo: "Open Spotify again" },
  ],
  settings: {
    quiet: "23:00 to 08:00: nothing on Discord unless it's critical",
    discord: "The tech posts in #tech-support in the compAIny server",
    model: "Sonnet 5.6, medium effort; Opus 5.6 when you ask for a diagnosis",
    permissions: [
      { name: "Full Disk Access", granted: false, note: "Not given to bun on purpose: every bun program would get it. Mail and Messages sizes stay unknown." },
      { name: "Accessibility", granted: false, note: "Not needed: the tech doesn't press buttons in other apps." },
      { name: "Admin password", granted: false, note: "Never stored. You type it on a work order, for that one order." },
    ],
  },
};

// ---- Live ------------------------------------------------------------------

let state = sample;
const listeners = new Set<() => void>();
const set = (next: Basement) => {
  state = next;
  for (const listener of listeners) listener();
};
export const useBasement = () =>
  useSyncExternalStore((listener) => {
    listeners.add(listener);
    return () => listeners.delete(listener);
  }, () => state);
export const basement = () => state;

export function update(change: (now: Basement) => Partial<Basement>) {
  set({ ...state, ...change(state) });
}

/** The tech's moods, in turn, so the mockup shows each of them. */
const MOODS: { state: TechState; doing: string; ms: number }[] = [
  { state: "idle", doing: "Watching the racks", ms: 9_000 },
  { state: "thinking", doing: "Thinking about the memory", ms: 5_000 },
  { state: "acting", doing: "Checking the racks", ms: 7_000 },
  { state: "idle", doing: "Having a coffee", ms: 8_000 },
  { state: "waiting", doing: "Waiting for you at the help desk", ms: 12_000 },
];

let started = false;
/** Makes the numbers move, and the tech go about his day. */
export function goLive() {
  if (started) return;
  started = true;
  let mood = 0, moodUntil = Date.now() + MOODS[0]!.ms;
  setInterval(() => {
    const { metrics: m, tech } = state;
    const wobble = (value: number, by: number, low = 0, high = 1) => Math.min(high, Math.max(low, value + (Math.random() - 0.5) * by));
    const next: Partial<Basement> = {
      metrics: {
        ...m,
        cpu: wobble(m.cpu, 0.08, 0.06, 0.6),
        gpu: wobble(m.gpu, 0.03, 0.01, 0.3),
        network: { down: wobble(m.network.down, 0.6 * MB, 0.05 * MB, 4 * MB), up: wobble(m.network.up, 0.1 * MB, 0.01 * MB, 1 * MB) },
        memory: { ...m.memory, used: wobble(m.memory.used, 0.2 * GB, 10 * GB, 13 * GB) },
      },
    };
    if (Date.now() > moodUntil && !state.paused) {
      mood = (mood + 1) % MOODS.length;
      moodUntil = Date.now() + MOODS[mood]!.ms;
      next.tech = { ...tech, state: MOODS[mood]!.state, doing: MOODS[mood]!.doing };
    }
    update(() => next);
  }, 1000);
}
