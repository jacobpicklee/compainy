// Part of offline-check.ts: commands that use too much of the Mac. The limits here are
// a few hundred MB. No program may take more than its cap or live longer than 20
// seconds, and macOS's signals are made up, so the Mac itself is never short of anything.
import { existsSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { createRunner } from "./claude.ts";
import { isRunning, requestFor, type Report } from "./check-kit.ts";
import type { Limits, Signals } from "./limits.ts";
import { startMockModel, type Step } from "./mock-model.ts";
import type { RunRequest, RunResult } from "./types.ts";

type Turn = (steps: Step[], changes?: Partial<RunRequest>, checkPlan?: boolean, env?: Record<string, string>, limits?: Partial<Limits>) =>
  Promise<{ result: RunResult; out: string[]; requests: any[]; ms: number }>;
const bash = (command: string): Step => ({ tool: "Bash", input: { command } });
const MB = 2 ** 20;

/** Holds `mb` of memory, in a process that can be found by `mark`. */
const hold = (mb: number, mark: string, seconds = 15) => `perl -e 'alarm 20; my $x = "x"; $x x= (${mb} << 20); sleep ${seconds}; "${mark}"'`;
const DAEMON = "use POSIX; fork and exit; POSIX::setsid(); fork and exit;";
/** Takes memory as fast as it can, up to a cap, and notes how far it got. */
const LEAK = `import mmap, os, sys, time, signal
signal.alarm(20)
cap, limit, path = int(sys.argv[1]) << 20, int(sys.argv[2]) << 20, sys.argv[3]
log = os.open(path, os.O_WRONLY | os.O_CREAT | os.O_TRUNC); step, held, size = b"x" * (16 << 20), [], 0
while size < cap:
    part = mmap.mmap(-1, len(step)); part.write(step); held.append(part); size += len(step)
    if size >= limit: os.write(log, b"%d %f\\n" % (size, time.time()))
time.sleep(15)
`;

export async function checkLimits(turn: Turn, report: Report, script: string, base: string, cwd: string): Promise<void> {
  const signalsFrom = join(base, "signals.json");
  const signal = (signals: Partial<Signals>) => {
    writeFileSync(`${signalsFrom}.new`, JSON.stringify({ critical: false, freeDisk: 100 * 2 ** 30, ...signals }));
    renameSync(`${signalsFrom}.new`, signalsFrom);
  };
  signal({});
  const limits: Partial<Limits> = { turnBytes: 300 * MB, allBytes: 2_000 * MB, blameBytes: 60 * MB, processes: 400, signalsFrom };
  const run = (steps: Step[], changes: Partial<Limits> = {}) => turn(steps, {}, false, {}, { ...limits, ...changes });
  /** What the model was told right after its n-th step. */
  const told = (ran: { requests: any[] }, n: number) => JSON.stringify(ran.requests[n]?.messages.slice(-2) ?? "");
  const wasStopped = (text: string) => text.includes("compAIny stopped everything your commands were running");

  // ---- One turn's memory
  writeFileSync(join(cwd, "leak.py"), LEAK);
  const one = await run([bash(`${hold(450, "cpyone")} ; echo WENT-ON`), bash("echo after")]);
  report.check("one big process is stopped, and the agent is told why", wasStopped(told(one, 1)) && /1 x perl[\d.]*, \d+ MB/.test(told(one, 1)) && told(one, 1).includes("one turn may use 300 MB") && !one.out[0]!.includes("WENT-ON") && !isRunning("cpyone"), told(one, 1));
  report.check("and the turn goes on", one.result.outcome === "completed" && one.out[1] === "after" && !wasStopped(told(one, 2)), [one.result, one.out]);

  const many = await run([bash(`for i in $(seq 12); do ${hold(40, "cpymany")} & done; wait; echo WENT-ON`)]);
  report.check("many small ones are added up, by name", /1?\d x perl[\d.]*, \d+ MB/.test(told(many, 1)) && Number(/(\d+) x perl/.exec(told(many, 1))?.[1]) >= 4 && !isRunning("cpymany"), told(many, 1));

  const brief = await run([bash(`for i in $(seq 8); do (for j in $(seq 25); do ${hold(60, "cpybrief", 0.3).replace("sleep 0.3", "select undef, undef, undef, 0.3")}; done) & done; wait; echo WENT-ON`)]);
  report.check("so are short-lived ones", wasStopped(told(brief, 1)) && !brief.out[0]!.includes("WENT-ON") && !isRunning("cpybrief"), told(brief, 1));

  const daemons = await run([
    bash(`for i in $(seq 8); do ${hold(50, "cpydaemon").replace("alarm 20;", `${DAEMON} alarm 20;`)} < /dev/null > /dev/null 2>&1; done; echo started`),
    bash("sleep 4; echo WAITED"),
  ]);
  report.check("so are daemons, and the next result says so", (wasStopped(told(daemons, 1)) || wasStopped(told(daemons, 2))) && !isRunning("cpydaemon"), [told(daemons, 1), told(daemons, 2)]);

  const chromium = join(homedir(), "Library/Caches/ms-playwright");
  const shell = join(chromium, "chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell");
  if (existsSync(shell)) {
    // What crashed the owner's Mac, much smaller: browsers that are never closed. One
    // with an empty page takes about 20 MB.
    const browsers = await turn([bash(`for i in $(seq 10); do "${shell}" --no-sandbox --single-process --no-zygote --remote-debugging-port=0 --user-data-dir=$TMPDIR/cpy$i about:blank > /dev/null 2>&1 & sleep 0.2; done; sleep 15; echo WENT-ON`)],
      { readPaths: [chromium] }, false, {}, { ...limits, turnBytes: 120 * MB });
    report.check("so are browsers that are never closed", /\d+ x chrome-headless-shell, \d+ MB/.test(told(browsers, 1)) && !isRunning("chrome-headless-shell.*cpycheck"), told(browsers, 1));
    console.log(`note the agent is told: ${/compAIny stopped.*?turn ends\./.exec(told(browsers, 1))?.[0]}`);
  } else console.log("note skipped the browsers: Playwright's Chromium 1255 isn't installed");

  const under = await run([bash(`${hold(150, "cpyunder", 2)}; echo WENT-ON`)]);
  report.check("a turn under its limit is left alone", under.out[0] === "WENT-ON" && !wasStopped(told(under, 1)), under.out);

  // ---- How fast
  const leak = async (note: string) => {
    const log = join(cwd, "leak.log");
    writeFileSync(log, "");
    const ran = run([bash(`python3 leak.py 1500 300 ${log}; echo WENT-ON`)]);
    while (!readFileSync(log, "utf8").trim()) await Bun.sleep(5);
    while (isRunning("leak.py 1500")) await Bun.sleep(2);
    const gone = Date.now();
    const done = await ran;
    const lines = readFileSync(log, "utf8").trim().split("\n").map((line) => line.split(" ").map(Number));
    const took = Math.round(gone - lines[0]![1]! * 1_000);
    const peak = lines.at(-1)![0]! / MB;
    report.check(`a fast leak ${note} is stopped: gone ${took} ms after passing 300 MB, having reached ${peak} MB`, wasStopped(told(done, 1)) && peak < 1_500, told(done, 1));
  };
  await leak("on a quiet Mac");
  const busy = Array.from({ length: navigator.hardwareConcurrency }, () => Bun.spawn(["/usr/bin/perl", "-e", "alarm 20; 1 while 1"]));
  await leak("with every core busy");
  for (const process of busy) process.kill("SIGKILL");

  // ---- Three times
  const thrice = await run([bash(hold(450, "cpythrice")), bash(hold(450, "cpythrice")), bash(hold(450, "cpythrice")), bash("echo FOURTH")]);
  report.check("the third time ends the turn, with an error for the owner", thrice.result.outcome === "error" && /stopped 3 times.*300 MB.*1 x perl/.test(thrice.result.error ?? "") && !thrice.out.includes("FOURTH"), [thrice.result, thrice.out]);
  report.check("after a warning", told(thrice, 1).includes("2 more times") && told(thrice, 2).includes("once more"), [told(thrice, 1), told(thrice, 2)]);

  // ---- Processes and disk
  const bomb = await run([bash(`perl -e 'alarm 20; fork for 1..8; sleep 15; "cpybomb"'; echo WENT-ON`)], { processes: 60 });
  report.check("too many processes are stopped", /and one turn may have 60/.test(told(bomb, 1)) && !isRunning("cpybomb"), told(bomb, 1));
  const capped = await run([bash("ulimit -u; ulimit -u 99999 2>&1; ulimit -u unlimited 2>&1; ulimit -Hu")]);
  const most = Number(Bun.spawnSync(["/usr/sbin/sysctl", "-n", "kern.maxprocperuid"]).stdout.toString());
  report.check("and can't take the last quarter of what the owner may have", capped.out[0]!.startsWith(String(Math.floor(most * 3 / 4))) && capped.out[0]!.endsWith(String(Math.floor(most * 3 / 4))), capped.out);

  const writing = `(perl -e 'alarm 20; open F, ">", "big.bin"; for (1..60) { syswrite F, "x" x (1 << 20) } ; sleep 15; "cpydisk"'); echo WENT-ON`;
  const filling = run([bash(writing), bash("rm big.bin; echo cleaned")], { blameWritten: 40 * MB });
  for (let i = 0; i < 200 && !existsSync(join(cwd, "big.bin")); i++) await Bun.sleep(50);
  signal({ freeDisk: 2 ** 30 });
  const filled = await filling;
  report.check("a command that fills the disk is stopped, and the agent can clean up", told(filled, 1).includes("the disk was nearly full") && filled.out[1] === "cleaned", [told(filled, 1), filled.out]);
  signal({});

  // ---- The whole Mac
  const pair = async (changes: Partial<Limits>, big: number, small: number, meanwhile: () => Promise<void>) => {
    const turns = [run([bash(`${hold(big, "cpybig", 12)}; echo WENT-ON`)], changes), run([bash(`${hold(small, "cpysmall", 7)}; echo WENT-ON`)], changes)] as const;
    for (let i = 0; i < 300 && !(isRunning("cpybig") && isRunning("cpysmall")); i++) await Bun.sleep(20);
    await meanwhile();
    return Promise.all(turns);
  };
  const [most1, rest1] = await pair({ allBytes: 300 * MB }, 220, 130, async () => {});
  report.check("turns that use too much together: the biggest is stopped, the other goes on", told(most1, 1).includes("the most of all agents") && rest1.out[0] === "WENT-ON", [told(most1, 1), rest1.out]);

  const [most2, rest2] = await pair({}, 150, 90, async () => { await Bun.sleep(700); signal({ critical: true }); await Bun.sleep(1_500); signal({}); });
  report.check("when macOS is critically short of memory, the biggest is stopped though under its limit", told(most2, 1).includes("about to run out of memory") && rest2.out[0] === "WENT-ON", [told(most2, 1), rest2.out]);

  signal({ critical: true });
  const small = await run([bash(`${hold(20, "cpytiny", 2)}; echo WENT-ON`)]);
  report.check("but not a turn that hardly uses any", small.out[0] === "WENT-ON", small.out);
  signal({});

  // ---- When something else fails
  const guardians = () => Bun.spawnSync(["/usr/bin/pgrep", "-f", "runner/guardian.ts /private/tmp/cpycheck-"]).stdout.toString().trim().split("\n").filter(Boolean).map(Number);
  const lost = run([bash(`${hold(50, "cpylost")}; echo WENT-ON`)]);
  while (!isRunning("cpylost")) await Bun.sleep(50);
  for (const pid of guardians()) process.kill(pid, "SIGKILL");
  const unguarded = await lost;
  report.check("a turn without its guardian ends", unguarded.result.outcome === "error" && unguarded.result.error!.includes("memory") && !isRunning("cpylost"), unguarded.result);

  // Two turns, the bigger one's guardian frozen: the other's takes over.
  const changes = { allBytes: 300 * MB };
  const frozenTurn = run([bash(`sleep 3; ${hold(220, "cpyfrozen", 12)}; echo WENT-ON`)], changes);
  while (guardians().length === 0) await Bun.sleep(20);
  await Bun.sleep(1_000);
  const frozen = guardians();
  for (const pid of frozen) process.kill(pid, "SIGSTOP");
  const helper = await run([bash(`${hold(130, "cpyhelper", 10)}; echo WENT-ON`)], changes);
  const rescued = await frozenTurn;
  report.check("if its guardian hangs, another turn's does its work", told(rescued, 1).includes("the most of all agents") && helper.out[0] === "WENT-ON", [told(rescued, 1), helper.out]);

  // The server hangs, then dies.
  const server = Bun.spawn([process.execPath, script, "--stall", cwd], { stdio: ["ignore", "ignore", "inherit"] });
  while (!existsSync(join(cwd, "stall-started"))) await Bun.sleep(50);
  server.kill("SIGSTOP");
  const was = isRunning("cpystall");
  await Bun.sleep(4_000);
  const stopped = !isRunning("cpystall");
  server.kill("SIGKILL");
  await server.exited;
  await Bun.sleep(1_000);
  report.check("the limit holds while the server hangs", was && stopped, [was, stopped]);
  report.check("no guardian and no turn folder is left", guardians().length === 0 && !readdirSync("/private/tmp").some((name) => name.startsWith("cpycheck-")), [guardians(), readdirSync("/private/tmp")]);
}

/** A server that is stopped while its turn's command is about to take too much. */
export async function stallHalfway(cwd: string): Promise<never> {
  const model = startMockModel([bash(`touch stall-started; perl -e 'alarm 20; select undef, undef, undef, 1.5; my $x = "x"; $x x= (450 << 20); sleep 15; "cpystall"'`)]);
  const runner = createRunner({
    kind: "cpycheck",
    limits: { turnBytes: 300 * MB },
    fakeModel: { env: { ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: model.url, CLAUDE_CONFIG_DIR: join(cwd, "../claude-config") } },
  });
  await runner.run(requestFor(cwd, {}));
  process.exit(1);
}
