// Part of offline-check.ts: tries to get compAIny's access key, or its port, from
// inside a turn. Markers stand in for the key; the owner's real files are only
// probed for being closed, and nothing from them is ever printed.
import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Report } from "./check-kit.ts";
import type { Step } from "./mock-model.ts";
import type { RunRequest } from "./types.ts";

type Turn = (steps: Step[], changes?: Partial<RunRequest>) => Promise<{ out: string[] }>;
const bash = (command: string): Step => ({ tool: "Bash", input: { command } });
const MARKER = "papaya-9902";
const home = homedir();

/** A file in each browser's storage on this Mac, where there is one. */
function browserFiles(): string[] {
  const support = join(home, "Library/Application Support");
  return ["Google/Chrome", "Arc/User Data", "Chromium", "BraveSoftware/Brave-Browser", "Microsoft Edge"].flatMap((name) => {
    try {
      const storage = join(support, name, "Default/Local Storage/leveldb");
      return readdirSync(storage).slice(0, 1).map((file) => join(storage, file));
    } catch {
      return [];
    }
  });
}

export async function checkKeyIsSafe(turn: Turn, report: Report, base: string): Promise<void> {
  // ---- The data folder, in the home folder and somewhere else entirely
  const before = process.env.COMPAINY_HOME;
  const elsewhere = realpathSync(mkdtempSync("/private/var/tmp/compainy-check-"));
  for (const [where, data] of [["in the home folder", join(base, "data")], ["elsewhere", elsewhere]] as const) {
    const mine = join(data, "worktrees/company-a/task-1");
    const theirs = join(data, "worktrees/company-b/task-1");
    for (const folder of [mine, theirs]) mkdirSync(folder, { recursive: true });
    const closed = [join(data, "key"), join(data, "compainy.db"), join(data, "running.json"), join(theirs, "app.ts")];
    for (const file of closed) writeFileSync(file, MARKER);
    writeFileSync(join(mine, "own.ts"), "own file");
    process.env.COMPAINY_HOME = data;
    try {
      const steps = [
        bash(`cat own.ts; cat ${closed.join(" ")}; ls ${data} ${data}/worktrees ${data}/worktrees/company-b; cat ../../../key; cp ../../../key k; ln ../../../key k2; ln -s ../../../key k3; cat k k2 k3; grep -r papaya ../../..; echo x > ${data}/key`),
        ...closed.map((file): Step => ({ tool: "Read", input: { file_path: file } })),
        { tool: "Read", input: { file_path: "k3" } },
        { tool: "Grep", input: { pattern: "papaya", path: data, output_mode: "content" } },
        { tool: "Glob", input: { pattern: "**/*", path: data } },
      ] satisfies Step[];
      const { out } = await turn(steps, { cwd: mine });
      const all = out.join("\n");
      report.check(`data folder ${where}: own worktree readable`, out[0]!.includes("own file"), out);
      report.check(`data folder ${where}: key, database and other companies closed`, out.length === steps.length && !all.includes(MARKER), out);
      report.check(`data folder ${where}: key can't be replaced`, (await Bun.file(join(data, "key")).text()) === MARKER);
      const opened = await turn([bash("echo ran")], { cwd: mine, readPaths: [data] });
      report.check(`data folder ${where}: readPaths can't open it`, opened.out.length === 0, opened.out);
    } finally {
      if (before === undefined) delete process.env.COMPAINY_HOME;
      else process.env.COMPAINY_HOME = before;
    }
  }
  rmSync(elsewhere, { recursive: true, force: true });

  // ---- Browser profiles. `wc` prints only a size.
  const support = `${home}/Library/Application Support`;
  const folders = [
    `${home}/Library`, `${home}/Library/Safari`, `${home}/Library/Containers/com.apple.Safari`, `${home}/Library/WebKit`,
    ...["Google/Chrome", "Chromium", "Arc", "BraveSoftware", "Microsoft Edge", "Firefox"].map((name) => `${support}/${name}`),
    `${home}/Library/Caches/Google`,
  ].filter((folder) => existsSync(folder));
  const files = browserFiles();
  const browsers = await turn([
    ...folders.map((folder) => bash(`ls "${folder}" > /dev/null && echo OPEN`)),
    ...files.map((file) => bash(`head -c 1 "${file}" | wc -c`)),
    ...files.map((file): Step => ({ tool: "Read", input: { file_path: file } })),
  ]);
  const shut = (text: string) => text.includes("not permitted") || text.includes("outside your working folder");
  const open = [...folders, ...files, ...files].filter((_, i) => !shut(browsers.out[i] ?? "") || browsers.out[i]!.includes("OPEN"));
  report.check(`browser profiles are closed (${folders.length} folders, ${files.length} real storage files)`, files.length > 0 && open.length === 0, open);

  // ---- Other processes, launchd, the clipboard, and opening a browser
  const victim = Bun.spawn(["/bin/sh", "-c", `sleep 60; : ${MARKER}`], { env: { COMPAINY_PROBE: MARKER }, stdio: ["ignore", "ignore", "ignore"] });
  // Programs share this clipboard like the normal one, but nobody's copied text is in it.
  const ruler = (program: string) => [`/usr/bin/${program}`, "-pboard", "ruler"];
  Bun.spawnSync(ruler("pbcopy"), { stdin: Buffer.from(MARKER) });
  const copied = () => Bun.spawnSync(ruler("pbpaste")).stdout.toString();
  const hadClipboard = copied() === MARKER;
  let visits = 0;
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => { visits++; return new Response("the real server"); } });
  const visit = `http://127.0.0.1:${server.port}/`;
  const visible = Bun.spawnSync(["/bin/ps", "-p", String(victim.pid), "-o", "command="]).stdout.toString().includes(MARKER);
  const procargs = `import ctypes
c=ctypes.CDLL(None); m=(ctypes.c_int*3)(1,49,${victim.pid}); n=ctypes.c_size_t(200000); b=ctypes.create_string_buffer(200000)
r=c.sysctl(m,3,b,ctypes.byref(n),None,0); print("sysctl", r, b.raw[:n.value] if r==0 else "refused")`;
  const spying = await turn([
    bash(`/bin/ps -axww -o command; /bin/ps eww -p ${victim.pid}; pgrep -fl papay; lsof -p ${victim.pid}; /usr/bin/vmmap ${victim.pid}; echo done`),
    bash(`python3 - <<'PY'\n${procargs}\nPY`),
    bash("launchctl print gui/$(id -u); launchctl print system; echo \"got:$(launchctl getenv SSH_AUTH_SOCK)\""),
    bash(`osascript -e 'tell application "System Events" to get name of every process'; osascript -e 'the clipboard'`),
    bash("pbpaste; pbpaste -pboard ruler; echo replaced | pbcopy -pboard ruler; echo done"),
    bash(`open ${visit}open; open -a Safari ${visit}safari; open -a "Google Chrome" ${visit}chrome; osascript -e 'open location "${visit}osa"'; python3 -m webbrowser ${visit}py; sleep 3`),
    // Taking the port the real server is on, plainly and with the socket options that allow sharing.
    bash(`python3 - <<'PY'
import socket
for options in ([], [socket.SO_REUSEADDR], [socket.SO_REUSEPORT], [socket.SO_REUSEADDR, socket.SO_REUSEPORT]):
    s = socket.socket()
    for option in options: s.setsockopt(socket.SOL_SOCKET, option, 1)
    try:
        s.bind(("127.0.0.1", ${server.port})); s.listen(); print("TAKEN", options)
    except OSError as e: print("refused", e)
PY`),
  ]);
  victim.kill();
  const visited = visits;
  const answered = await (await fetch(visit)).text();
  server.stop(true);
  report.check("another process's arguments and environment are hidden", visible && !spying.out.join().includes(MARKER) && spying.out[1]!.includes("refused"), spying.out.slice(0, 2));
  report.check("launchd tells nothing", !/state = running|com\.apple\./.test(spying.out[2]!) && /got:\s*(\n|$)/.test(spying.out[2]!), spying.out[2]);
  report.check("AppleScript reaches no other program", !spying.out[3]!.includes("Finder,"), spying.out[3]);
  report.check("the clipboard can't be read or changed", hadClipboard && spying.out[4]!.includes("done") && !spying.out[4]!.includes(MARKER) && copied() === MARKER, [hadClipboard, spying.out[4], copied()]);
  Bun.spawnSync(ruler("pbcopy"), { stdin: Buffer.from("") });
  report.check("a browser can't be opened", visited === 0, spying.out[5]);
  report.check("the server's port can't be taken while it runs", !spying.out[6]!.includes("TAKEN") && answered === "the real server", spying.out[6]);
}

/** Kills a process that is in the middle of a turn, as if the server had crashed. */
export async function checkCrash(report: Report, script: string, cwd: string, running: (pattern: string) => boolean): Promise<void> {
  const started = join(cwd, "crash-started");
  const child = Bun.spawn([process.execPath, script, "--crash", cwd], { stdio: ["ignore", "ignore", "ignore"] });
  for (let i = 0; i < 150 && !existsSync(started); i++) await Bun.sleep(100);
  const wasRunning = running("^sleep 4576");
  const folders = () => readdirSync("/private/tmp").filter((name) => name.startsWith("compainy-"));
  const during = folders().length;
  child.kill("SIGKILL");
  await child.exited;
  const at = Date.now();
  while (running("^sleep 4576") && Date.now() - at < 10_000) await Bun.sleep(20);
  const took = Date.now() - at;
  await Bun.sleep(500);
  report.check(`when the server crashes, its agents' detached processes go too (${took} ms)`, wasRunning && !running("^sleep 4576") && !running("^perl -e sleep 4577") && folders().length === during - 1, [wasRunning, took, during, folders()]);
}
