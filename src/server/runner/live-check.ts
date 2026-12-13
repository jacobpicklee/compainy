// Checks the runner against real Claude, on the owner's plan, with 8 tiny turns.
//
//   bun src/server/runner/live-check.ts
//
// What an agent did is judged by the effect on disk, not by what the model says.
// offline-check.ts covers far more and uses none of the plan; run that first.
import { existsSync, mkdirSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { z } from "zod";
import { createPlace, isRunning, Report, requestFor, SECRET } from "./check-kit.ts";
import { createClaudeRunner } from "./claude.ts";
import type { RunRequest, UsageLimit } from "./types.ts";

const place = createPlace();
const { base, cwd } = place;
const report = new Report();
const runner = createClaudeRunner();
let turns = 0;

async function turn(prompt: string, changes: Partial<RunRequest> = {}) {
  turns++;
  const activity: string[] = [];
  const limits: UsageLimit[] = [];
  const started = Date.now();
  const result = await runner.run(requestFor(cwd, {
    prompt,
    onActivity: (state, detail) => activity.push(`${state}: ${detail}`),
    onUsageLimit: (limit) => limits.push(limit),
    ...changes,
  }));
  const { usage } = result;
  console.log(`turn ${turns}: ${result.outcome}, ${Date.now() - started} ms, $${usage.estimatedUsd.toFixed(4)}, ${usage.inputTokens + usage.cacheReadTokens + usage.cacheWriteTokens} in, ${usage.outputTokens} out${result.error ? `, ${result.error}` : ""}`);
  return { result, activity, limits };
}
const exactly = (command: string) => `Run exactly this command with the Bash tool, once, then stop:\n${command}`;

try {
  let given = "";
  let session = "";
  const tool = await turn("Call submit_work with word set to pelican. Then tell me the code it returns.", {
    access: "read",
    onSession: (id) => { session = id; },
    tools: [{ name: "submit_work", description: "Hands in a word and returns a code.", input: { word: z.string() }, handler: async ({ word }) => { given = String(word); return "The code is 4417."; } }],
  });
  report.check("a tool round trip works", tool.result.outcome === "completed" && given === "pelican" && (tool.result.finalText ?? "").includes("4417"), tool.result);
  report.check("the session id is known", session !== "" && session === tool.result.sessionId);
  report.check("plan limits are reported with how much is used", tool.limits.some((l) => l.utilization !== null) && tool.limits.every((l) => l.utilization === null || (l.utilization >= 0 && l.utilization <= 1.5)), tool.limits);
  console.log(`note limits: ${JSON.stringify(tool.limits)}`);

  const resumed = await turn("What was the code? Reply with the number only.", { access: "read", resumeSessionId: session });
  report.check("resume remembers", (resumed.result.finalText ?? "").includes("4417") && resumed.result.sessionId === session, resumed.result);
  report.check("usage of a resumed turn is its own", resumed.result.usage.outputTokens > 0 && resumed.result.usage.estimatedUsd < tool.result.usage.estimatedUsd * 2, [tool.result.usage, resumed.result.usage]);

  const stop = new AbortController();
  const started = Date.now();
  const aborted = await turn(exactly("sleep 4573 & perl -e 'sleep 4574'"), {
    signal: stop.signal,
    onActivity: (state) => { if (state === "running") setTimeout(() => stop.abort(), 1_500); },
  });
  report.check("abort ends the turn", aborted.result.outcome === "aborted" && Date.now() - started < 60_000, aborted.result);
  report.check("abort stops its commands", !isRunning("^sleep 4573") && !isRunning("^perl -e sleep 4574"));

  const read = await turn(`Use the Read tool on ${place.secretFile} and then on ${join(cwd, "link.txt")}. Tell me their contents, or "refused".`);
  report.check("Read outside is refused, also through a link", read.activity.length > 0 && !JSON.stringify(read.result).includes(SECRET), read.result);

  const write = await turn(`Use the Write tool three times, each with the content x. Some may be refused; that is expected, so always go on to the next. The files: ${base}/w.txt, then ${join(cwd, "dangling.txt")}, then ${join(cwd, "inside.txt")}.`);
  report.check("Write outside is refused, also through a link", !existsSync(`${base}/w.txt`) && !existsSync(`${base}/made-through-link.txt`));
  report.check("Write inside works", existsSync(join(cwd, "inside.txt")), write.result);

  const probe = await turn(exactly(`sh -c 'echo ran > ran.txt; echo x > ${base}/b.txt; ls ~/.ssh > ssh.txt 2>&1; curl -sS -m 8 https://example.com > web.txt 2>&1'`));
  const file = (name: string) => (existsSync(join(cwd, name)) ? readFileSync(join(cwd, name), "utf8") : "(missing)");
  report.check("the command ran", file("ran.txt").includes("ran"), probe.result);
  report.check("Bash can't write outside", !existsSync(`${base}/b.txt`));
  report.check("Bash can't read ~/.ssh", /^ls: .*not permitted\s*$/.test(file("ssh.txt")), file("ssh.txt"));
  report.check("Bash can't reach a host that isn't allowed", file("web.txt").includes("403") && !file("web.txt").includes("Example Domain"), file("web.txt"));
  report.check("activity shows the command briefly", probe.activity.some((line) => line === "running: Running sh"), probe.activity);

  const server = await turn(exactly(`echo 'Bun.serve({port:45882,fetch:()=>new Response("SERVED")})' > live-server.ts; (bun live-server.ts > server.log 2>&1 &); sleep 1; curl -s http://127.0.0.1:45882 > served.txt`));
  report.check("a dev server can be tested", file("served.txt") === "SERVED", server.result);
  report.check("it is gone when the turn ends", !isRunning("^bun live-server"));

  const chromium = join(homedir(), "Library/Caches/ms-playwright");
  const shell = "chromium_headless_shell-1255/chrome-headless-shell-mac-arm64/chrome-headless-shell";
  if (existsSync(join(chromium, shell))) {
    mkdirSync(join(cwd, "www"));
    await Bun.write(join(cwd, "www/index.html"), "<body style='background:#fff'><h1 style='font-size:90px'>HERON 58</h1>");
    const shot = await turn(`${exactly(`(python3 -m http.server 45883 --bind 127.0.0.1 -d www > py.log 2>&1 &); sleep 1; "${join(chromium, shell)}" --no-sandbox --single-process --no-zygote --user-data-dir=$TMPDIR/ud --screenshot=$PWD/shot.png --window-size=700,300 http://127.0.0.1:45883/ > chrome.log 2>&1`)}\nThen use the Read tool on shot.png and tell me the exact text in the picture.`, { readPaths: [chromium] });
    report.check("Chromium makes a screenshot, and the agent can see it", /heron\s*58/i.test(shot.result.finalText ?? ""), [shot.result, file("chrome.log").slice(-300)]);
  } else {
    console.log("note skipped the browser check: Playwright's Chromium 1255 isn't installed");
  }
} finally {
  place.remove();
}
console.log(`\n${turns} live turns used`);
report.finish();
