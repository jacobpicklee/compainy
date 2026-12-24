// Which programs on this Mac Tailscale brings the owner to from their other devices.
import { type parseServe, readServe } from "../../tailscale.ts";

type Config = NonNullable<ReturnType<typeof parseServe>>;

/** The local ports that Tailscale Serve passes on to. */
export function portsOf(config: Config): number[] {
  const parts = [config, ...Object.values(config.Foreground ?? {}), ...Object.values(config.Services ?? {})];
  const proxies = parts.flatMap(({ Web }) => Object.values(Web ?? {})).flatMap(({ Handlers }) => Object.values(Handlers ?? {})).flatMap(({ Proxy: to }) => (to ? [to] : []));
  return [...new Set(proxies.flatMap((to) => Number(/^(?:\w+:\/\/)?(?:127\.0\.0\.1|localhost|\[::1\])?:?(\d+)(?:\/|$)/.exec(to)?.[1]) || []))];
}

export const servedPorts = async () => portsOf((await readServe()) ?? {});
