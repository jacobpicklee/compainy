// Tailscale Serve gives this server an https address on the owner's private
// network. What it passes on is read from Tailscale itself, so there's nothing
// to configure. Serve keeps the Host, Origin and WebSocket protocol headers as
// the browser sent them, even a Host that isn't its own, so they're checked here.
import { existsSync } from "node:fs";
import { z } from "zod";

interface ServeConfig {
  TCP?: Record<string, { HTTPS?: boolean }> | null;
  Web?: Record<string, { Handlers?: Record<string, { Proxy?: string }> | null }> | null;
  AllowFunnel?: Record<string, boolean> | null;
  /** Entries that last as long as a `tailscale serve` command is left running. */
  Foreground?: Record<string, ServeConfig> | null;
  /** Entries with a name and address of their own instead of this computer's. */
  Services?: Record<string, ServeConfig> | null;
}

const dictionary = <T extends z.ZodType>(value: T) => z.record(z.string(), value).nullish();
const serveConfig: z.ZodType<ServeConfig> = z.object({
  TCP: dictionary(z.object({ HTTPS: z.boolean().optional() })),
  Web: dictionary(z.object({ Handlers: dictionary(z.object({ Proxy: z.string().optional() })) })),
  AllowFunnel: dictionary(z.boolean()),
  get Foreground() { return dictionary(serveConfig); },
  get Services() { return dictionary(serveConfig); },
});

/** Reads the output of `tailscale serve status --json`. Null when it isn't that. */
export function parseServe(text: string): ServeConfig | null {
  try {
    return serveConfig.nullable().parse(JSON.parse(text)) ?? {};
  } catch {
    return null;
  }
}

// ---- What Serve passes to this server

export interface Served {
  /** Where the website can be used, such as https://mac.example.ts.net:4600. */
  addresses: string[];
  /** Addresses that lead here but aren't safe to use. */
  refused: { address: string; why: string }[];
}

const portOf = (site: string) => site.slice(site.lastIndexOf(":") + 1);
const within = (config: ServeConfig): ServeConfig[] => [config, ...Object.values(config.Foreground ?? {}), ...Object.values(config.Services ?? {})];

/** Where a handler leads, if it's a plain http server: "127.0.0.1:4600/". */
function target(proxy: string | undefined): string | null {
  if (!proxy) return null;
  const full = /^\d+$/.test(proxy) ? `http://127.0.0.1:${proxy}` : proxy.includes("://") ? proxy : `http://${proxy}`;
  const url = URL.parse(full);
  return url?.protocol === "http:" ? `${url.hostname}:${url.port || 80}${url.pathname}${url.search}` : null;
}

export function served(config: ServeConfig, port: number): Served {
  const here = `127.0.0.1:${port}/`;
  const result: Served = { addresses: [], refused: [] };
  const parts = within(config);
  for (const part of parts) {
    for (const [site, { Handlers }] of Object.entries(part.Web ?? {})) {
      const targets = Object.entries(Handlers ?? {}).map(([path, { Proxy }]) => ({ path, to: target(Proxy) }));
      const leadsHere = targets.some(({ to }) => to?.startsWith(here) || to?.startsWith(`localhost:${port}/`));
      const address = URL.parse(`https://${site}`)?.origin;
      if (!leadsHere || !address) continue;
      const refuse = (why: string) => void result.refused.push({ address, why });
      if (parts.some((other) => other.AllowFunnel?.[site])) refuse("Tailscale Funnel makes it public, so anyone on the internet could reach it");
      else if (!part.TCP?.[portOf(site)]?.HTTPS) refuse("it doesn't use https");
      // Pages at one address share their storage, so another app there could read the key.
      else if (targets.length > 1 || targets[0]!.path !== "/") refuse("it isn't only for compAIny, and other apps at the same address could read your key");
      else if (targets[0]!.to !== here) refuse(`it has to lead to exactly http://127.0.0.1:${port}, because localhost can also mean another program`);
      else if (!result.addresses.includes(address)) result.addresses.push(address);
    }
  }
  return result;
}

// ---- Running Tailscale

export function findTailscale(): string | null {
  const app = "/Applications/Tailscale.app/Contents/MacOS/Tailscale";
  return Bun.which("tailscale") ?? (existsSync(app) ? app : null);
}

// Without this, the app's own program may open its window instead.
export const tailscaleEnv = () => ({ ...process.env, TAILSCALE_BE_CLI: "1" });

/** What a command prints, or null when it fails or takes too long. */
export async function askTailscale(args: string[], timeout = 4_000, command = findTailscale()): Promise<string | null> {
  if (!command) return null;
  try {
    const child = Bun.spawn([command, ...args], { env: tailscaleEnv(), stdin: "ignore", stdout: "pipe", stderr: "ignore" });
    const answer = Promise.all([new Response(child.stdout).text(), child.exited]).then(([text, code]) => (code === 0 ? text : null));
    let timer: Timer;
    // Not only by stopping the command: something it started could keep its output open.
    const tooLong = new Promise<null>((resolve) => (timer = setTimeout(() => (child.kill("SIGKILL"), resolve(null)), timeout)));
    return await Promise.race([answer, tooLong]).finally(() => clearTimeout(timer));
  } catch {
    return null;
  }
}

export async function readServe(): Promise<ServeConfig | null> {
  const text = await askTailscale(["serve", "status", "--json"]);
  return text === null ? null : parseServe(text);
}

// ---- For the server

const MAX_AGE = 5_000;

/** The addresses of a running server. Follows changes, at most this many seconds late. */
export class ServeAddresses {
  private latest: Promise<string[]> | null = null;
  private readAt = 0;
  private logged = "";

  constructor(private port: () => number, private read: () => Promise<ServeConfig | null> = readServe, private log: (line: string) => void = console.warn, private now: () => number = Date.now) {}

  /** Empty when Tailscale is missing, stopped or signed out. */
  list(): Promise<string[]> {
    if (!this.latest || this.now() - this.readAt >= MAX_AGE) {
      this.readAt = this.now();
      this.latest = this.load();
    }
    return this.latest;
  }

  /** Whether a Host header names one of them. Tailscale is only asked about names it could have given out. */
  async has(host: string): Promise<boolean> {
    return /^[a-z0-9.-]+\.ts\.net(:\d+)?$/.test(host) && (await this.list()).includes(`https://${host}`);
  }

  private async load(): Promise<string[]> {
    const { addresses, refused } = served((await this.read().catch(() => null)) ?? {}, this.port());
    const lines = refused.map(({ address, why }) => `compAIny doesn't answer at ${address}: ${why}.`).join("\n");
    if (lines && lines !== this.logged) this.log(lines);
    this.logged = lines;
    return addresses;
  }
}

// ---- For `bun run share`

export type SharePlan = { do: "add" | "remove"; args: string[] } | { do: "nothing"; addresses: string[] } | { do: "refuse"; why: string };

/** The site at this https port of this computer. Services have addresses of their own, so theirs don't count. */
function atPort(config: ServeConfig, port: number) {
  const parts = [config, ...Object.values(config.Foreground ?? {})];
  return {
    taken: parts.some((part) => part.TCP?.[port] || Object.keys(part.Web ?? {}).some((site) => portOf(site) === String(port))),
    funnel: parts.some((part) => Object.entries(part.AllowFunnel ?? {}).some(([site, on]) => on && portOf(site) === String(port))),
  };
}

export function planShare(config: ServeConfig, port: number): SharePlan {
  const { addresses, refused } = served(config, port);
  if (addresses.length) return { do: "nothing", addresses };
  const { taken, funnel } = atPort(config, port);
  if (funnel) return { do: "refuse", why: `Tailscale Funnel is on for port ${port}, which makes it public. Turn Funnel off for that port first.` };
  const mine = refused.find(({ address }) => new URL(address).port === String(port));
  if (mine) return { do: "refuse", why: `Tailscale already has ${mine.address}, but compAIny can't use it: ${mine.why}.` };
  if (taken) return { do: "refuse", why: `Tailscale already uses port ${port} for something else. Start compAIny on another port, such as PORT=${port + 1} bun start.` };
  return { do: "add", args: ["serve", "--bg", `--https=${port}`, `http://127.0.0.1:${port}`] };
}

export function planUnshare(config: ServeConfig, port: number): SharePlan {
  // Only what `share` sets up: this port, in the background, for compAIny alone.
  const { addresses } = served({ ...config, Foreground: null, Services: null }, port);
  const own = addresses.filter((address) => new URL(address).port === String(port));
  // Turning a port off takes away everything there, so nothing else may be using it.
  const sites = Object.keys(config.Web ?? {}).filter((site) => portOf(site) === String(port));
  if (own.length === 1 && sites.length === 1) return { do: "remove", args: ["serve", `--https=${port}`, "off"] };
  if (atPort(config, port).taken) return { do: "refuse", why: `What Tailscale has on port ${port} wasn't set up by bun run share, so it stays as it is.` };
  return { do: "nothing", addresses: served(config, port).addresses };
}
