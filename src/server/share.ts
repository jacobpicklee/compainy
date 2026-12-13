// `bun run share`: lets the owner's other devices reach the running server over
// Tailscale. `bun run share --off` takes that away again. Touches nothing else
// that Tailscale serves, and never makes anything public.
import { homedir } from "node:os";
import { join } from "node:path";
import { findRunning } from "./key.ts";
import { askTailscale, findTailscale, planShare, planUnshare, readServe, served, tailscaleEnv } from "./tailscale.ts";

function stop(why: string): never {
  console.error(why);
  process.exit(1);
}

const [option, ...more] = process.argv.slice(2);
if (more.length || (option !== undefined && option !== "--off")) stop("Use: bun run share, or bun run share --off");
const off = option === "--off";

const running = findRunning(process.env.COMPAINY_HOME || join(homedir(), ".compainy"));
if (!running && !off) stop("compAIny isn't running. Start it with: bun start");
const port = running?.port ?? Number(process.env.PORT || 4600);

const tailscale = findTailscale();
if (!tailscale) stop("Tailscale isn't installed on this Mac. Get it at https://tailscale.com/download, sign in, then run this again.");
const state = JSON.parse((await askTailscale(["status", "--json", "--peers=false"])) ?? "{}") as { BackendState?: string };
if (state.BackendState !== "Running") stop("Tailscale isn't connected. Open it, sign in, then run this again.");
const read = async () => (await readServe()) ?? stop("Couldn't read what Tailscale serves, so nothing was changed. Try again.");

const plan = (off ? planUnshare : planShare)(await read(), port);
if (plan.do === "refuse") stop(plan.why);
if (plan.do === "add" || plan.do === "remove") {
  // The owner sees what Tailscale says: the first time, it may ask them to turn on https for their network.
  const child = Bun.spawn([tailscale, ...plan.args], { env: tailscaleEnv(), stdin: "inherit", stdout: off ? "ignore" : "inherit", stderr: "inherit" });
  if ((await child.exited) !== 0) stop("Tailscale couldn't do that. See its message above.");
}

const { addresses, refused } = served(await read(), port);
for (const { address, why } of refused) console.warn(`compAIny doesn't answer at ${address}: ${why}.`);
if (off) {
  if (plan.do === "remove") console.log("compAIny is no longer shared. Everything else that Tailscale serves is as it was.");
  else if (!addresses.length) console.log("compAIny wasn't shared, so there was nothing to turn off.");
  if (addresses.length) console.log(`It can still be reached at ${addresses.join(" and ")}, which bun run share didn't set up.`);
} else {
  if (!addresses.length) stop("Tailscale took the change, but compAIny isn't shared yet. Check: tailscale serve status");
  console.log(`Your devices on Tailscale can reach compAIny at:\n\n  ${addresses.join("\n  ")}\n\nTo sign one in, open compAIny on this Mac, click the door of the building and choose "Open on another device".`);
}
