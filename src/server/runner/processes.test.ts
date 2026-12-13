import { expect, test } from "bun:test";
import { processesOf, stopProcessesOf } from "./processes.ts";
import { createTurnFolder } from "./turn-folder.ts";

const inSandboxOf = (cache: string, command: string[]) =>
  Bun.spawn(
    ["/usr/bin/sandbox-exec", "-p", `(version 1)(allow default)(deny file-write*)(allow file-write* (subpath "${cache}") (subpath "/dev"))`, ...command],
    { stdio: ["ignore", "ignore", "ignore"] },
  );

test.if(process.platform === "darwin")("stops a fully detached process of this turn, and no one else's", async () => {
  const mine = createTurnFolder();
  const other = createTurnFolder();
  try {
    await inSandboxOf(mine.cache, ["/usr/bin/perl", "-e", "use POSIX; fork and exit; POSIX::setsid(); fork and exit; exec 'sleep', '60'"]).exited;
    const neighbour = inSandboxOf(other.cache, ["/bin/sleep", "60"]);
    await Bun.sleep(200);
    expect(processesOf(mine.cache)).toHaveLength(1);
    expect(await stopProcessesOf(mine.cache)).toEqual([]);
    expect(processesOf(mine.cache)).toEqual([]);
    expect(processesOf(other.cache)).toEqual([neighbour.pid]);
  } finally {
    await stopProcessesOf(mine.cache);
    await stopProcessesOf(other.cache);
    mine.remove();
    other.remove();
  }
});
