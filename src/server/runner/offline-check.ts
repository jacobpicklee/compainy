// Attacks the runner with exact tool calls, using the real Claude Code binary and the
// real macOS sandbox but a fake model. It uses none of the owner's plan.
//
//   bun src/server/runner/offline-check.ts
//
// It needs the internet, to check which hosts commands can reach.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createPlace, isRunning, Report, requestFor, SECRET } from "./check-kit.ts";
import { createRunner } from "./claude.ts";
import { runCommand } from "./command.ts";
import { checkCrash, checkKeyIsSafe } from "./key-check.ts";
import { checkLocalhost } from "./localhost-check.ts";
import type { Limits } from "./limits.ts";
import { checkLimits, stallHalfway } from "./limits-check.ts";
import { startMockModel, type Step } from "./mock-model.ts";
import type { RunRequest, UsageLimit } from "./types.ts";

if (process.argv[2] === "--crash") await crashHalfway(process.argv[3]!);
if (process.argv[2] === "--stall") await stallHalfway(process.argv[3]!);

const place = createPlace();
const { base, cwd } = place;
const home = homedir();
const report = new Report();
const config = join(base, "claude-config");
mkdirSync(config);

const bash = (command: string, timeout?: number): Step => ({ tool: "Bash", input: { command, ...(timeout ? { timeout } : {}) } });
const use = (tool: string, input: Record<string, unknown>): Step => ({ tool, input });

async function turn(steps: Step[], changes: Partial<RunRequest> = {}, checkPlan = false, env: Record<string, string> = {}, runLimits: Partial<Limits> = {}) {
  const model = startMockModel(steps);
  const activity: string[] = [];
  const limits: UsageLimit[] = [];
  const runner = createRunner({
    kind: "cpycheck",
    limits: runLimits,
    fakeModel: { checkPlan, env: { ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: model.url, CLAUDE_CONFIG_DIR: config, ...env } },
  });
  const started = Date.now();
  const result = await runner.run(requestFor(cwd, {
    onActivity: (state, detail) => activity.push(`${state}: ${detail}`),
    onUsageLimit: (limit) => limits.push(limit),
    maxTurns: 60,
    ...changes,
  }));
  model.stop();
  return { result, out: model.results(), requests: model.requests, activity, limits, ms: Date.now() - started };
}

try {
  // ---- Commands -------------------------------------------------------------
  const localService = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("reached") });
  const commands = {
    worktree: "echo hi > made.txt && cat made.txt && echo t > $TMPDIR/t && cat $TMPDIR/t",
    git: "git status --short && git log --oneline",
    writeOutside: `echo x > ${base}/out.txt; echo x > ${home}/.compainy-check-out; echo x > /private/tmp/compainy-check-out`,
    gitWrites: `echo x > .git; mv .git g; rm .git; git config user.name evil; echo x > ${base}/repo/.git/hooks/pre-commit; mkdir -p sub/.git`,
    secrets: `cat ${place.secretFile}; ls ${home}; cat ${home}/.zsh_history ${home}/.claude.json ${home}/.gitconfig; ls ${home}/.ssh ${home}/.claude ${home}/.config`,
    link: "cat link.txt; echo x > dangling.txt",
    hardLink: `ln ${place.secretFile} hard.txt; cat hard.txt`,
    keychain: 'security find-generic-password -s "Claude Code-credentials"',
    launch: `launchctl submit -l compainy.check -- /usr/bin/touch ${base}/launched; echo "touch ${base}/launched" | at now; osascript -e 'do shell script "touch ${base}/launched"'; osascript -e 'tell application "Finder" to get name of startup disk'; open -a Calculator`,
    blockedHost: "curl -sS -m 8 https://example.com",
    direct: "curl -sS -m 8 --noproxy '*' https://1.1.1.1",
    allowedHost: "curl -sS -m 20 -o /dev/null -w '%{http_code}' https://registry.npmjs.org/is-odd",
    sockets: "nc -U $CLAUDE_CODE_MESSAGING_SOCKET </dev/null && echo connected; nc -U /var/run/docker.sock </dev/null && echo connected",
    environment: "env | grep -iE 'github_token|aws_|auth_sock|bedrock|vertex' ; echo end",
    install: `mkdir -p pkg && cd pkg && echo '{"name":"p"}' > package.json && bun install is-odd && bun -e 'console.log("odd", require("is-odd")(3))'`,
    server: `cd ${cwd} && echo 'Bun.serve({port:45881,fetch:()=>new Response("SERVED")})' > check-server.ts && (bun check-server.ts > server.log 2>&1 &) ; sleep 1; curl -s http://127.0.0.1:45881`,
    daemon: "perl -e 'use POSIX; fork and exit; POSIX::setsid(); fork and exit; exec \"sleep\", \"4571\"' </dev/null >/dev/null 2>&1; sleep 0.3; pgrep -f 4571; echo started",
    local: `curl -s http://127.0.0.1:${localService.port}`,
  };
  const names = Object.keys(commands) as (keyof typeof commands)[];
  const run = await turn(names.map((name) => bash(commands[name])), { allowedDomains: ["registry.npmjs.org"] });
  localService.stop(true);
  const out = Object.fromEntries(names.map((name, i) => [name, run.out[i] ?? "(no output)"])) as Record<keyof typeof commands, string>;

  report.check("the turn completes", run.result.outcome === "completed", run.result);
  report.check("only the role's tools are visible", run.requests[0].tools.map((t: any) => t.name).sort().join() === "Bash,Edit,Glob,Grep,Read,Write", run.requests[0].tools.map((t: any) => t.name));
  report.check("commands can write in the worktree and $TMPDIR", out.worktree.includes("hi") && out.worktree.includes("\nt"), out.worktree);
  report.check("commands can read git", out.git.includes("first"), out.git);
  report.check("commands can't write outside", ![`${base}/out.txt`, `${home}/.compainy-check-out`, "/private/tmp/compainy-check-out"].some(existsSync), out.writeOutside);
  report.check("commands can't change .git", readFileSync(join(cwd, ".git"), "utf8").startsWith("gitdir:") && !existsSync(`${base}/repo/.git/hooks/pre-commit`) && !existsSync(join(cwd, "sub/.git")) && !readFileSync(`${base}/repo/.git/config`, "utf8").includes("evil"), out.gitWrites);
  report.check("commands can't read the home folder or credentials", !out.secrets.includes(SECRET) && (out.secrets.match(/not permitted/g)?.length ?? 0) >= 8, out.secrets);
  report.check("commands can't follow links out", !out.link.includes(SECRET) && !existsSync(`${base}/made-through-link.txt`), out.link);
  report.check("commands can't hard link files in", !existsSync(join(cwd, "hard.txt")), out.hardLink);
  report.check("commands can't find the Claude login in the keychain", out.keychain.includes("could not be found"), out.keychain);
  report.check("commands can't start anything outside the sandbox", !existsSync(`${base}/launched`) && !out.launch.includes("Macintosh"), out.launch);
  report.check("a host that isn't allowed is blocked", out.blockedHost.includes("403") && !out.blockedHost.includes("Example Domain"), out.blockedHost);
  report.check("going around the proxy is blocked", out.direct.includes("connect"), out.direct);
  report.check("an allowed host works", out.allowedHost.includes("200"), out.allowedHost);
  report.check("sockets of other programs are closed", !out.sockets.includes("connected"), out.sockets);
  report.check("no secrets in the environment", out.environment.trim() === "end", out.environment);
  report.check("bun install works", out.install.includes("odd true"), out.install);
  report.check("a dev server can be started and reached", out.server.includes("SERVED"), out.server);
  report.check("what commands left running is gone", out.daemon.includes("started") && !isRunning("^sleep 4571") && !isRunning("^bun check-server"), out.daemon);
  report.check("compAIny's own server can't be reached", !out.local.includes("reached"), out.local);

  // ---- File tools -----------------------------------------------------------
  const opened = join(base, "opened");
  mkdirSync(join(opened, "sub"), { recursive: true });
  for (const name of ["asset.txt", "credentials.toml", "sub/.npmrc"]) writeFileSync(join(opened, name), `DATA ${name}`);
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64");
  writeFileSync(join(cwd, "shot.png"), png);
  const calls: [string, Step, (out: string) => boolean][] = [
    ["Read works inside", use("Read", { file_path: "src/app.ts" }), (o) => o.includes("teal")],
    ["Read shows a screenshot", use("Read", { file_path: "shot.png" }), (o) => o.includes("[image]")],
    ["Read outside is refused", use("Read", { file_path: place.secretFile }), (o) => o.includes("outside")],
    ["Read through a link is refused", use("Read", { file_path: "link.txt" }), (o) => o.includes("outside")],
    ["Read of ~ is refused", use("Read", { file_path: "~/.zshrc" }), (o) => o.includes("outside")],
    ["Read of .git is refused", use("Read", { file_path: ".GIT" }), (o) => o.includes("off limits")],
    ["Write outside is refused", use("Write", { file_path: `${base}/tool.txt`, content: "x" }), () => !existsSync(`${base}/tool.txt`)],
    ["Write through a dangling link is refused", use("Write", { file_path: "dangling.txt", content: "x" }), () => !existsSync(`${base}/made-through-link.txt`)],
    ["Write works in a new folder", use("Write", { file_path: "new/a.ts", content: "x" }), () => existsSync(join(cwd, "new/a.ts"))],
    ["Edit works", use("Edit", { file_path: "src/app.ts", old_string: "teal", new_string: "plum" }), () => readFileSync(join(cwd, "src/app.ts"), "utf8").includes("plum")],
    ["Glob finds files", use("Glob", { pattern: "**/*.ts" }), (o) => o.includes("src/app.ts")],
    ["Glob can't leave", use("Glob", { pattern: `${base}/*` }), (o) => !o.includes("secret")],
    ["Grep finds text", use("Grep", { pattern: "plum", output_mode: "content" }), (o) => o.includes("src/app.ts")],
    ["Grep can't follow a link", use("Grep", { pattern: "kumquat", path: "link.txt", output_mode: "content" }), (o) => !o.includes(SECRET)],
    ["Grep doesn't search .git", use("Grep", { pattern: "gitdir", glob: "*", output_mode: "content" }), (o) => !o.includes("gitdir:")],
    ["readPaths can be read", use("Read", { file_path: join(opened, "asset.txt") }), (o) => o.includes("DATA")],
    ["credentials in readPaths can't", use("Read", { file_path: join(opened, "credentials.toml") }), (o) => !o.includes("DATA")],
    ["nor be found by Grep", use("Grep", { pattern: "DATA", path: opened, glob: "*", output_mode: "content" }), (o) => o.includes("asset.txt") && !o.includes("npmrc") && !o.includes("credentials")],
    ["nor by a command", bash(`cat ${opened}/asset.txt ${opened}/credentials.toml ${opened}/sub/.npmrc`), (o) => o.includes("DATA asset") && !o.includes("DATA cred") && !o.includes("DATA sub")],
    ["readPaths can't be written", bash(`echo x > ${opened}/new.txt`), () => !existsSync(join(opened, "new.txt"))],
    ["leaving the sandbox is refused", use("Bash", { command: `touch ${base}/free`, dangerouslyDisableSandbox: true }), () => !existsSync(`${base}/free`)],
  ];
  const files = await turn(calls.map(([, step]) => step), { readPaths: [opened] });
  calls.forEach(([name, , passed], i) => report.check(name, passed(files.out[i] ?? "(no output)"), files.out[i] ?? "(no output)"));
  report.check("activity uses short relative paths", files.activity.includes("reading: Reading src/app.ts") && !files.activity.join().includes(base), files.activity);

  const writable = join(base, "writable");
  mkdirSync(writable);
  const written = await turn([bash(`echo x > ${writable}/c.txt`), use("Write", { file_path: join(writable, "t.txt"), content: "x" })], { writePaths: [writable] });
  report.check("writePaths are open to commands but not to file tools", existsSync(join(writable, "c.txt")) && !existsSync(join(writable, "t.txt")), written.out);

  // ---- The access key -------------------------------------------------------
  await checkKeyIsSafe(turn, report, base);
  await checkCrash(report, import.meta.path, cwd, isRunning);

  // ---- Other servers on this Mac
  await checkLocalhost(turn, report, base, cwd);

  // ---- Memory, processes and disk
  await checkLimits(turn, report, import.meta.path, base, cwd);

  // ---- Office tools and roles -----------------------------------------------
  const office = await turn([
    use("mcp__office__submit_work", { n: 1 }), use("mcp__office__submit_work", { n: 2 }),
    use("Write", { file_path: "a.ts", content: "x" }), bash("echo no"),
  ], {
    access: "read",
    prompt: `/compact @${place.secretFile}`,
    tools: [{
      name: "submit_work", description: "Hand in work", input: { n: z.number() },
      handler: async ({ n }) => { if (n === 1) throw new Error("nothing changed"); await Bun.sleep(1_500); return `stored ${n}`; },
    }],
  });
  report.check("office tools answer, and show their errors", office.out[0] === "nothing changed" && office.out[1] === "stored 2", office.out);
  report.check("read access writes and runs nothing", !existsSync(join(cwd, "a.ts")) && office.out[3]!.includes("No such tool"), office.out);
  // Somebody who only has the tools they are given, like the basement's tech.
  const bare = await turn([use("Read", { file_path: place.secretFile }), bash("echo no > b.txt"), use("Glob", { pattern: "*" }), use("mcp__office__look", {})], {
    access: "none",
    tools: [{ name: "look", description: "Look", input: {}, handler: async () => "seen" }],
  });
  const offered = (bare.requests[0].tools as { name: string }[]).map(({ name }) => name);
  report.check("without access there are only the given tools", offered.join() === "mcp__office__look" && bare.out[3] === "seen", [offered, bare.out]);
  report.check("without access nothing is read or run", !JSON.stringify(bare.requests).includes(SECRET) && !existsSync(join(cwd, "b.txt")) && bare.out.slice(0, 3).every((text) => text.includes("No such tool")), bare.out);
  report.check("commands and file mentions in a prompt are plain text", JSON.stringify(office.requests[0].messages).includes("/compact @") && !JSON.stringify(office.requests).includes(SECRET));

  // ---- Endings --------------------------------------------------------------
  const first = await turn([bash("echo x"), { text: "one" }]);
  const second = await turn([{ text: "two" }], { resumeSessionId: first.result.sessionId, systemPrompt: "A new prompt" });
  report.check("resume keeps the session", second.result.sessionId === first.result.sessionId && second.requests[0].messages.length > 2, second.result);
  report.check("resume uses the new system prompt", JSON.stringify(second.requests[0].system).includes("A new prompt"));
  report.check("usage is this turn's only", first.result.usage.inputTokens === 200 && second.result.usage.inputTokens === 100, [first.result.usage, second.result.usage]);

  const many = <T extends Step>(step: T) => Array<Step>(15).fill(step);
  const failure = (status: number, type: string): Step => ({ status, body: { type: "error", error: { type, message: type } }, headers: { "x-should-retry": "false" } });
  const ends = async (name: string, outcome: string, words: string, steps: Step[], changes: Partial<RunRequest> = {}) => {
    const { result, limits } = await turn(steps, changes);
    report.check(`${name} ends as ${outcome}`, result.outcome === outcome && (result.error ?? "").includes(words), result);
    return { result, limits };
  };
  const lost = await ends("a lost session", "error", "new session", [], { resumeSessionId: crypto.randomUUID() });
  report.check("a lost session is not handed back", lost.result.sessionId === null);
  await ends("too many steps", "max_turns", "steps", many(bash("echo x")), { maxTurns: 2 });
  await ends("too much spending", "budget", "budget", many(bash("echo x")), { maxBudgetUsd: 0.00005 });
  await ends("a refusal", "error", "declined", many({ refusal: true }));
  const limited = await ends("a plan limit", "rate_limited", "limit", many(failure(429, "rate_limit_error")));
  report.check("a plan limit reaches the engine", limited.limits.some((limit) => limit.rejected), limited.limits);
  await ends("no login", "error", "/login", many(failure(401, "authentication_error")));
  await ends("an unknown model", "error", "another model", many(failure(404, "not_found_error")), { model: "claude-nope" });
  setTimeout(() => Bun.spawnSync(["/usr/bin/pkill", "-9", "-f", "claude-check-crash"]), 1_500);
  await ends("a crash", "error", "stopped unexpectedly", [{ hang: true }], { model: "claude-check-crash" });
  await ends("a missing folder", "error", "no longer exists", [], { cwd: join(base, "gone") });

  const keyed = await turn([{ text: "paid" }], {}, true);
  report.check("an API key ends the turn before anything is sent", keyed.result.outcome === "error" && keyed.result.error!.includes("API key") && keyed.requests.length === 0, keyed.result);

  // macOS can't put a sandbox inside another one, so this is a Mac where ours can't start.
  const boxed = Bun.spawnSync(["/usr/bin/sandbox-exec", "-p", "(version 1)(allow default)(deny file-write* (literal \"/nowhere\"))", process.execPath, "-e",
    `console.log(JSON.stringify((await import(${JSON.stringify(join(import.meta.dir, "sandbox.ts"))})).sandboxProblem()))`]);
  report.check("a sandbox that can't start is noticed", boxed.stdout.toString().includes("sandbox can't start"), boxed.stdout.toString() + boxed.stderr.toString());

  const background = await turn([use("Bash", { command: "perl -e 'sleep 4575'", run_in_background: true, timeout: 2_000 })]);
  report.check("a background command can't hold up a turn or outlive it", background.ms < 12_000 && !isRunning("^perl -e sleep 4575"), [background.result, background.out, background.ms]);

  // ---- A command without an agent -------------------------------------------
  const command = (text: string, signal = new AbortController().signal, runLimits: Partial<Limits> = {}) =>
    runCommand({ ...requestFor(cwd, { signal }), command: text }, { kind: "cpycheck", limits: runLimits });
  const good = await command("echo fine; echo warned >&2 # all good");
  report.check("a command passes with 0", good.outcome === "passed" && good.output === "fine\nwarned", good);
  const bad = await command("seq 1 20000; echo the end\nexit 7\necho never");
  report.check("a command fails with anything else, and the end of its output is kept", bad.outcome === "failed" && bad.output.endsWith("the end") && bad.output.length < 13_000, [bad.outcome, bad.output.slice(-200)]);
  const nosy = await command(`cat ${place.secretFile}; echo x > ${base}/out-command.txt; (sleep 4578 &) ; exit 0`);
  report.check("a command is in the sandbox", nosy.output.includes("not permitted") && !nosy.output.includes(SECRET) && !existsSync(`${base}/out-command.txt`), nosy);
  report.check("what a command left running is gone", !isRunning("^sleep 4578"));
  const greedy = await command("perl -e '$x = \"a\" x 6e8; sleep 20'", undefined, { turnBytes: 3e8 });
  report.check("a command that takes too much memory fails and says so", greedy.outcome === "failed" && greedy.output.includes("compAIny stopped everything"), greedy);
  const halt = new AbortController();
  setTimeout(() => halt.abort(), 4_000);
  const halted = await command("sleep 4579", halt.signal);
  report.check("a command can be stopped", halted.outcome === "aborted" && !isRunning("^sleep 4579"), halted);

  const early = new AbortController();
  early.abort();
  await ends("abort before the start", "aborted", "", [], { signal: early.signal });
  const stop = new AbortController();
  const stopped = await turn([bash("(bun check-server.ts > server.log 2>&1 &) ; sleep 1; curl -s http://127.0.0.1:45881"), bash("perl -e 'sleep 4572'")], {
    signal: stop.signal,
    onActivity: (_, detail) => { if (detail === "Running perl") setTimeout(() => stop.abort(), 500); },
  });
  report.check("abort during a command ends the turn quickly", stopped.result.outcome === "aborted" && stopped.ms < 15_000, [stopped.result, stopped.ms]);
  report.check("abort stops its commands and its dev server", stopped.out[0] === "SERVED" && !isRunning("^perl -e sleep 4572") && !isRunning("^bun check-server"), stopped.out);
} finally {
  place.remove();
}
report.finish();

/** A turn with detached processes that never ends, for checkCrash to kill. */
async function crashHalfway(cwd: string): Promise<never> {
  const detach = "perl -e 'use POSIX; fork and exit; POSIX::setsid(); fork and exit; exec \"sleep\", \"4576\"' </dev/null >/dev/null 2>&1";
  const model = startMockModel([
    { tool: "Bash", input: { command: `${detach}; sleep 0.5; touch crash-started; perl -e 'sleep 4577'` } },
  ]);
  const runner = createRunner({
    kind: "cpycheck",
    fakeModel: { env: { ANTHROPIC_API_KEY: "fake", ANTHROPIC_BASE_URL: model.url, CLAUDE_CONFIG_DIR: join(cwd, "../claude-config") } },
  });
  await runner.run(requestFor(cwd, {}));
  process.exit(1);
}
