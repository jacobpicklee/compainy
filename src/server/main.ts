import { mkdirSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { HTMLBundle } from "bun";
import { keyLink, localAddress } from "../shared/auth.ts";
import { Basement } from "./basement/index.ts";
import { servedPorts } from "./basement/observe/served.ts";
import { openHands } from "./basement/ops/index.ts";
import { startDiscord } from "./discord/index.ts";
import { planOf } from "./engine/apart.ts";
import { Engine } from "./engine/index.ts";
import { messageOf } from "./errors.ts";
import { checkGitVersion } from "./git.ts";
import { startServer } from "./http.ts";
import { ensureKey, noteRunning, noteStopped } from "./key.ts";
import { createRunner } from "./runner/claude.ts";
import { runCommand } from "./runner/command.ts";
import type { AgentRunner } from "./runner/types.ts";
import { Store } from "./store.ts";
import { ServeAddresses } from "./tailscale.ts";

async function loadRunner(): Promise<AgentRunner> {
  if (process.env.COMPAINY_FAKE) {
    const { createFakeRunner } = await import("./runner/fake.ts");
    const delay = process.env.COMPAINY_FAKE_DELAY;
    return createFakeRunner(delay ? { delayMs: Number(delay) } : {});
  }
  return { ...createRunner({}), command: (request) => runCommand(request) };
}

async function loadWebsite(): Promise<HTMLBundle | undefined> {
  const path = join(import.meta.dir, "../web/index.html");
  if (!(await Bun.file(path).exists())) return undefined;
  return ((await import(path)) as { default: HTMLBundle }).default;
}

/** The agents can work without it, so whatever is wrong with it doesn't stop the server. */
function openBasement(store: Store, home: string, engine: Engine): Basement | undefined {
  try {
    return new Basement({ store, home, plan: planOf(engine), served: servedPorts, hands: (asks) => openHands({ data: home, dryRun: Boolean(process.env.COMPAINY_FAKE), ...asks }) });
  } catch (error) {
    console.error("The basement couldn't open:", error);
  }
}

async function main(): Promise<() => Promise<void>> {
  const port = Number(process.env.PORT || 4600);
  if (!Number.isInteger(port) || port < 0 || port > 65535) throw new Error("PORT must be a number from 0 to 65535.");
  await checkGitVersion();
  const [runner, website] = [await loadRunner(), await loadWebsite()];

  const folder = process.env.COMPAINY_HOME || join(homedir(), ".compainy");
  mkdirSync(folder, { recursive: true, mode: 0o700 });
  const home = realpathSync(folder);
  const store = new Store(home);
  const engine = new Engine({ store, runner, home, fake: Boolean(process.env.COMPAINY_FAKE) });
  const basement = openBasement(store, home, engine);
  let server: ReturnType<typeof startServer>;
  let key: string;
  const addresses = new ServeAddresses(() => server.port!);
  try {
    key = ensureKey(home);
    // First the port, so a server that can't be reached starts no work.
    server = startServer({ engine, basement, port, key, website, addresses, development: process.execArgv.includes("--hot") });
  } catch (error) {
    store.close();
    throw error;
  }
  await engine.start();
  basement?.start();
  noteRunning(home, server.port!);
  console.log(`compAIny is running${process.env.COMPAINY_FAKE ? " with pretend agents" : ""}. Open it with this link, which signs you in:\n\n  ${keyLink(localAddress(server.port!), key)}\n`);
  // Not waited for: the server is ready, with or without Tailscale.
  void addresses.list().then((list) => {
    if (list.length) console.log(`On your other devices, over Tailscale:\n\n  ${list.map((address) => keyLink(address, key)).join("\n  ")}\n`);
  });

  const stopDiscord = startDiscord({ engine, home, basement, addresses: async () => ({ shared: (await addresses.list())[0] ?? null, local: localAddress(server.port!) }) });

  return async () => {
    noteStopped(home);
    await stopDiscord();
    // The agents first: one that was still running could take the port and be handed the key.
    await engine.stop();
    await server.stop(true);
    await basement?.stop();
    store.close();
  };
}

// `bun --hot` runs this file again in the same process. The old server has to be gone first.
const shared = globalThis as { compainyStop?: Promise<(() => Promise<void>) | undefined> };
const previous = shared.compainyStop;
shared.compainyStop = (async () => {
  await (await previous)?.();
  try {
    return await main();
  } catch (error) {
    console.error(messageOf(error));
    if (!process.execArgv.includes("--hot")) process.exit(1);
  }
})();

if (!previous) {
  for (const signal of ["SIGINT", "SIGTERM"] as const) {
    process.on(signal, async () => {
      await (await shared.compainyStop)?.();
      process.exit(0);
    });
  }
}
