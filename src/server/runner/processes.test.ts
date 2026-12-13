import { expect, test } from "bun:test";
import { processesOf, stopProcessesOf } from "./processes.ts";
import { createTurnFolder } from "./turn-folder.ts";

const inSandboxOf = (root: string, command: string[]) =>
  Bun.spawn(
    ["/usr/bin/sandbox-exec", "-p", `(version 1)(allow default)(deny file-read* (subpath "/private/tmp"))(allow file-read* (subpath "${root}/guard"))`, ...command],
    { stdio: ["ignore", "ignore", "ignore"] },
  );

test.if(process.platform === "darwin")("stops a fully detached process of this turn, and no one else's", async () => {
  const mine = createTurnFolder();
  const other = createTurnFolder();
  try {
    await inSandboxOf(mine.root, ["/usr/bin/perl", "-e", "use POSIX; fork and exit; POSIX::setsid(); fork and exit; exec 'sleep', '60'"]).exited;
    const neighbour = inSandboxOf(other.root, ["/bin/sleep", "60"]);
    await Bun.sleep(200);
    expect(processesOf(mine.root)).toHaveLength(1);
    expect(await stopProcessesOf(mine.root)).toEqual([]);
    expect(processesOf(mine.root)).toEqual([]);
    expect(processesOf(other.root)).toEqual([neighbour.pid]);
  } finally {
    await stopProcessesOf(mine.root);
    await stopProcessesOf(other.root);
    mine.remove();
    other.remove();
  }
});
