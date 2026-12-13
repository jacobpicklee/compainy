import { afterAll, beforeAll, expect, test } from "bun:test";
import { chmodSync } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { KEY_PROTOCOL, SOCKET_PROTOCOL } from "../shared/auth.ts";
import { tempFolder, World } from "./engine/testing.ts";
import { startServer } from "./http.ts";
import { askTailscale, parseServe, planShare, planUnshare, served, ServeAddresses, type SharePlan } from "./tailscale.ts";

const NAME = "mac.tail1234.ts.net";

/** What `tailscale serve status --json` prints for these sites. */
const serve = (sites: Record<string, string | Record<string, string>>, more: object = {}) => ({
  TCP: Object.fromEntries(Object.keys(sites).map((port) => [port, { HTTPS: true }])),
  Web: Object.fromEntries(
    Object.entries(sites).map(([port, to]) => [
      `${NAME}:${port}`,
      { Handlers: Object.fromEntries(Object.entries(typeof to === "string" ? { "/": to } : to).map(([path, Proxy]) => [path, { Proxy }])) },
    ]),
  ),
  ...more,
});
const HERE = "http://127.0.0.1:4600";
const others = { 443: "http://127.0.0.1:3773", 8100: "http://127.0.0.1:8100" };
const at = (port: number | string) => `https://${NAME}${port === 443 ? "" : `:${port}`}`;

test("only addresses that lead to exactly this server count", () => {
  const addresses = (config: object, port = 4600) => served(config, port).addresses;
  expect(addresses(serve({ ...others, 4600: HERE }))).toEqual([at(4600)]);
  expect(addresses(serve({ 443: HERE }))).toEqual([at(443)]);
  expect(addresses(serve({ 4600: `${HERE}/` }))).toEqual([at(4600)]);
  expect(addresses(serve({ 4600: "4600" }))).toEqual([at(4600)]);
  expect(addresses({})).toEqual([]);
  expect(addresses(serve(others))).toEqual([]);
  // Something else, even if it looks alike.
  for (const to of ["http://127.0.0.1:46000", "http://127.0.0.1:460", "http://[::1]:4600", "http://[::]:4600", "https+insecure://127.0.0.1:4600", "http://127.0.0.1.evil.example:4600", "http://100.64.0.1:4600", "unix:/tmp/4600", "text"])
    expect(served(serve({ 4600: to }), 4600)).toEqual({ addresses: [], refused: [] });
  // A raw TCP forward has no name to check.
  expect(addresses({ TCP: { 4600: { TCPForward: "127.0.0.1:4600" } } })).toEqual([]);
  // Commands left running, and services, pass traffic on too.
  expect(addresses({ ...serve(others), Foreground: { abc: serve({ 4600: HERE }) } })).toEqual([at(4600)]);
  expect(addresses({ Services: { "svc:compainy": serve({ 443: HERE }) } })).toEqual([at(443)]);
});

test("addresses that aren't safe are refused, with the reason", () => {
  const why = (config: object) => {
    const { addresses, refused } = served(config, 4600);
    expect(addresses).toEqual([]);
    expect(refused).toHaveLength(1);
    return refused[0]!.why;
  };
  const funnel = { AllowFunnel: { [`${NAME}:4600`]: true } };
  expect(why(serve({ 4600: HERE }, funnel))).toContain("Funnel");
  // Wherever Funnel was turned on.
  expect(why({ ...serve({ 4600: HERE }), Foreground: { abc: funnel } })).toContain("Funnel");
  expect(why({ ...funnel, Foreground: { abc: serve({ 4600: HERE }) } })).toContain("Funnel");
  expect(why(serve({ 4600: "http://localhost:4600" }))).toContain("localhost");
  expect(why(serve({ 4600: `${HERE}/api` }))).toContain("exactly");
  expect(why(serve({ 4600: { "/": HERE, "/other": "http://127.0.0.1:9" } }))).toContain("other apps");
  expect(why(serve({ 443: { "/compainy": HERE } }))).toContain("other apps");
  expect(why({ ...serve({ 4600: HERE }), TCP: { 4600: { HTTP: true } } })).toContain("https");
  // Funnel for another site doesn't matter, and neither does a Funnel that's off.
  expect(served(serve({ ...others, 4600: HERE }, { AllowFunnel: { [`${NAME}:443`]: true, [`${NAME}:4600`]: false } }), 4600)).toEqual({ addresses: [at(4600)], refused: [] });
});

test("odd output from Tailscale means no addresses", () => {
  expect(parseServe("{}")).toEqual({});
  expect(parseServe("null")).toEqual({});
  for (const text of ["", "Tailscale is stopped.", "[]", '{"Web":3}', '{"AllowFunnel":{"a":"yes"}}']) expect(parseServe(text)).toBeNull();
  const config = serve({ ...others, 4600: HERE }, { AllowFunnel: { [`${NAME}:443`]: true }, Foreground: { abc: serve({ 5: HERE }) } });
  expect(parseServe(JSON.stringify(config))).toEqual(config);
});

test("a command that's missing, fails or hangs is given up on", async () => {
  const folder = tempFolder();
  const script = async (body: string) => {
    const path = join(folder, `${body.length}.sh`);
    await Bun.write(path, `#!/bin/sh\n${body}\n`);
    chmodSync(path, 0o755);
    return path;
  };
  expect(await askTailscale([], 1000, null)).toBeNull();
  expect(await askTailscale([], 1000, join(folder, "none"))).toBeNull();
  expect(await askTailscale([], 5000, await script("echo '{}'; exit 1"))).toBeNull();
  expect(await askTailscale(["a b"], 5000, await script('echo "$1"'))).toBe("a b\n");
  const start = Date.now();
  // The shell is stopped, but what it started keeps the output open.
  expect(await askTailscale([], 200, await script("sleep 4 & sleep 4"))).toBeNull();
  expect(Date.now() - start).toBeLessThan(2000);
  await rm(folder, { recursive: true });
});

// ---- The server's decisions

let world: World;
let server: ReturnType<typeof startServer>;
let config: object | null = null;
let reads = 0;
let clock = 0;
const log: string[] = [];
const KEY = "k".repeat(43);
beforeAll(async () => {
  world = await World.create();
  const addresses = new ServeAddresses(() => server.port!, async () => { reads++; return config; }, (line) => void log.push(line), () => clock);
  server = startServer({ engine: world.engine, port: 0, key: KEY, addresses });
});
afterAll(async () => {
  await server.stop(true);
  await world.destroy();
});
const ask = async (headers: Record<string, string>, path = "/api/status") =>
  (await fetch(`http://127.0.0.1:${server.port}${path}`, { headers: { authorization: `Bearer ${KEY}`, ...headers } })).status;
const here = () => `http://127.0.0.1:${server.port}`;
const later = () => void (clock += 5_000);

test("requests through Serve are let in by exact name, https origin and key", async () => {
  later();
  config = serve({ ...others, 14600: here() });
  const host = `${NAME}:14600`;
  const origin = `https://${host}`;
  expect(await ask({ host })).toBe(200);
  expect(await ask({ host, origin, "sec-fetch-site": "same-origin" })).toBe(200);
  expect(await ask({ host, authorization: "" })).toBe(401);
  expect(await ask({ host, authorization: `Bearer ${"x".repeat(43)}` })).toBe(401);
  for (const bad of [`http://${host}`, at(443), at(8100), here(), "null", "https://evil.example"]) expect(await ask({ host, origin: bad })).toBe(403);
  expect(await ask({ host, "sec-fetch-site": "same-site" })).toBe(403);
  // Forwarded names count for nothing. Serve passes on any Host a client makes up.
  for (const bad of [NAME, `${NAME}:443`, `${NAME}:8100`, `${NAME}:${server.port}`, `evil.ts.net:14600`, `evil.example:14600`, `${host}.evil.example`, `x@${host}`, "[fd7a:115c::1]:14600", `[::1]:${server.port}`])
    expect(await ask({ host: bad, "x-forwarded-host": host })).toBe(403);
  expect(await ask({ origin })).toBe(403);

  const open = (protocols: string[], headers: object) =>
    new Promise<string>((resolve) => {
      const socket = new WebSocket(`ws://127.0.0.1:${server.port}/ws`, { protocols, headers } as never);
      socket.onopen = () => (resolve(socket.protocol), socket.close());
      socket.onerror = () => resolve("refused");
    });
  const good = [SOCKET_PROTOCOL, KEY_PROTOCOL + KEY];
  expect(await open(good, { host, origin })).toBe(SOCKET_PROTOCOL);
  expect(await open([SOCKET_PROTOCOL], { host, origin })).toBe("refused");
  expect(await open(good, { host, origin: `http://${host}` })).toBe("refused");
  expect(await open(good, { host: `${NAME}:8100`, origin: at(8100) })).toBe("refused");
});

test("changes are noticed within seconds, and Tailscale isn't asked more often than that", async () => {
  later();
  const host = `${NAME}:14600`;
  config = {};
  expect(await ask({ host })).toBe(403);
  reads = 0;
  config = serve({ 14600: here() });
  for (let i = 0; i < 5; i++) expect(await ask({ host })).toBe(403);
  expect(reads).toBe(0);
  later();
  expect(await Promise.all([1, 2, 3].map(() => ask({ host })))).toEqual([200, 200, 200]);
  expect(reads).toBe(1);
  expect(await ask({})).toBe(200);
  expect(await ask({ host: "evil.example" })).toBe(403);

  // Turned into a public address while in use.
  later();
  config = serve({ 14600: here() }, { AllowFunnel: { [host]: true } });
  log.length = 0;
  expect(await ask({ host })).toBe(403);
  later();
  expect(await ask({ host })).toBe(403);
  expect(log).toEqual([expect.stringContaining(`https://${host}: Tailscale Funnel makes it public`)]);

  // Tailscale stopped or can't be read: this computer still works.
  later();
  config = null;
  expect(await ask({ host })).toBe(403);
  expect(await ask({})).toBe(200);
});

test("the website learns the addresses, but only with the key", async () => {
  later();
  config = serve({ 14600: here() });
  const response = await fetch(`${here()}/api/addresses`, { headers: { authorization: `Bearer ${KEY}` } });
  expect(await response.json()).toEqual({ addresses: [at(14600)] });
  expect(await ask({ authorization: "" }, "/api/addresses")).toBe(401);
});

// ---- bun run share

test("share adds its own entry, and only when the port is free", () => {
  const add: SharePlan = { do: "add", args: ["serve", "--bg", "--https=4600", HERE] };
  expect(planShare({}, 4600)).toEqual(add);
  expect(planShare(serve(others), 4600)).toEqual(add);
  expect(planShare(serve(others, { AllowFunnel: { [`${NAME}:443`]: true } }), 4600)).toEqual(add);
  expect(planShare({ Services: { "svc:x": serve({ 4600: "http://127.0.0.1:1" }) } }, 4600)).toEqual(add);
  expect(planShare(serve({ ...others, 4600: HERE }), 4600)).toEqual({ do: "nothing", addresses: [at(4600)] });
  expect(planShare(serve({ 443: HERE }), 4600)).toEqual({ do: "nothing", addresses: [at(443)] });

  const refused = (config: object) => {
    const plan = planShare(config, 4600);
    return plan.do === "refuse" ? plan.why : plan.do;
  };
  expect(refused(serve({ 4600: "http://127.0.0.1:9" }))).toContain("something else");
  expect(refused(serve({ 4600: "http://[::1]:4600" }))).toContain("something else");
  expect(refused({ TCP: { 4600: { TCPForward: "127.0.0.1:4600" } } })).toContain("something else");
  expect(refused({ Foreground: { abc: serve({ 4600: "http://127.0.0.1:9" }) } })).toContain("something else");
  expect(refused(serve({ 4600: { "/": HERE, "/x": "http://127.0.0.1:9" } }))).toContain("other apps");
  expect(refused(serve({ 4600: HERE }, { AllowFunnel: { [`${NAME}:4600`]: true } }))).toContain("Funnel");
  expect(refused({ AllowFunnel: { [`${NAME}:4600`]: true } })).toContain("Funnel");
});

test("share --off removes only its own entry", () => {
  expect(planUnshare(serve({ ...others, 4600: HERE }), 4600)).toEqual({ do: "remove", args: ["serve", "--https=4600", "off"] });
  expect(planUnshare({}, 4600)).toEqual({ do: "nothing", addresses: [] });
  expect(planUnshare(serve(others), 4600)).toEqual({ do: "nothing", addresses: [] });
  // Set up by hand at another port.
  expect(planUnshare(serve({ 443: HERE }), 4600)).toEqual({ do: "nothing", addresses: [at(443)] });
  const foreign: object[] = [
    serve({ 4600: "http://127.0.0.1:9" }),
    serve({ 4600: { "/": HERE, "/x": "http://127.0.0.1:9" } }),
    { Foreground: { abc: serve({ 4600: HERE }) } },
    { TCP: { 4600: { TCPForward: "127.0.0.1:4600" } } },
    { ...serve({ 4600: HERE }), Web: { ...serve({ 4600: HERE }).Web, "old.tail1234.ts.net:4600": { Handlers: { "/": { Proxy: "http://127.0.0.1:9" } } } } },
  ];
  for (const config of foreign) expect(planUnshare(config, 4600).do).toBe("refuse");
});
