// `bun run open`: opens the website, signed in, for a server that's already running.
import { homedir } from "node:os";
import { join } from "node:path";
import { keyLink, localAddress } from "../shared/auth.ts";
import { findRunning, loadKey } from "./key.ts";

const home = process.env.COMPAINY_HOME || join(homedir(), ".compainy");
// The server's own note says which port. Asking whoever answers on 4600 could hand the key to something else.
const running = findRunning(home);
const key = loadKey(home);
if (!running || !key) {
  console.error("compAIny isn't running. Start it with: bun start");
  process.exit(1);
}

// Through stdin, because other programs can see a command's arguments.
const child = Bun.spawn(["osascript", "-"], {
  stdin: new TextEncoder().encode(`open location "${keyLink(localAddress(running.port), key)}"\n`),
  stdout: "ignore",
  stderr: "inherit",
});
if ((await child.exited) !== 0) {
  console.error("Couldn't open the browser. Use the link that the server printed when it started.");
  process.exit(1);
}
console.log("Opened compAIny in your browser.");
