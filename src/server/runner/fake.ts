// Pretend agents for `bun run dev:fake` and the tests. Every role does its job by
// calling the tools it is given, and developers really change files.
//
// Put these in a card's title or text to see the less ordinary paths:
//   [ask]              the PM asks the owner a question first
//   [ask-dev]          the developer does
//   [fail-qa]          QA finds something the first time
//   [fail-review]      the Code Reviewer finds something the first time
//   [fail-review-forever]  the Code Reviewer always does: the owner gets the card with what is open
//   [mockup]           the PM wants a mock-up, and the UI/UX Engineer builds the card. They show
//                      another one until the owner's answer starts with "Looks good"
//   [limit]            the PM's first turn hits a plan limit that resets after 10 seconds
//   [card]             said to the PM: they add a card
//   [conflict]         the developer writes fake-work/shared.txt, so two such cards conflict
//   [silent]           the developer ends their turns without handing anything in
//   [error]            the developer's turns crash. In a wish for the office, the designer's do
//   [hang]             the developer never finishes (cancel the card to stop them)
//
// Said to the basement's tech:
//   [quit]             they ask to quit the biggest app that isn't protected, or [quit com.example.app]
//   [clean]            they ask to clean the first kind of space that can be cleaned whole
//   [limit], [error], [hang]  as above
//
// The text is only in a job's full prompt, not in follow-ups, so "ask first" and
// "hit a limit" happen once per job without the fake remembering anything.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { TECH } from "../../shared/basement.ts";
import type { ActivityState, Finding } from "../../shared/types.ts";
import { EXAMPLE_THEME } from "../example-theme.ts";
import { PICTURES_FOLDER } from "../pictures.ts";
import { png } from "../png.ts";
import type { Checker } from "../store.ts";
import type { AgentRunner, RunRequest, RunResult } from "./types.ts";

export interface FakeOptions {
  /** Length of one step. A turn has three or four. */
  delayMs?: number;
}

class Stop extends Error {
  constructor(readonly outcome: RunResult["outcome"]) {
    super(outcome);
  }
}

export function createFakeRunner({ delayMs = 1100 }: FakeOptions = {}): AgentRunner {
  return {
    async run(request) {
      const sessionId = request.resumeSessionId ?? `fake-${crypto.randomUUID()}`;
      const result = (outcome: RunResult["outcome"], error: string | null = null): RunResult => ({
        outcome,
        error,
        sessionId,
        finalText: null,
        usage: { inputTokens: 1200, outputTokens: 300, cacheReadTokens: 8000, cacheWriteTokens: 900, estimatedUsd: 0.01 },
      });
      const step = async (state: ActivityState, detail: string | null = null) => {
        if (request.signal.aborted) throw new Stop("aborted");
        request.onActivity(state, detail);
        await pause(delayMs, request.signal);
        if (request.signal.aborted) throw new Stop("aborted");
      };
      try {
        request.onSession(sessionId);
        await step("thinking");
        const said = await play(request, step);
        return { ...result("completed"), finalText: said ?? null };
      } catch (error) {
        if (error instanceof Stop) return result(error.outcome);
        return result("error", error instanceof Error ? error.message : String(error));
      }
    },
    async command({ signal }) {
      await pause(delayMs * 3, signal);
      return { outcome: signal.aborted ? "aborted" : "passed", output: "" };
    },
  };
}

function pause(ms: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve) => {
    if (ms <= 0 || signal.aborted) return resolve();
    const finish = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", finish);
      resolve();
    };
    const timer = setTimeout(finish, ms * (0.7 + Math.random() * 0.6));
    signal.addEventListener("abort", finish);
  });
}

/** Draws something like a page, and returns what a tool needs to show it. */
async function drawPage(cwd: string, name: string, width: number, height: number) {
  const pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const isText = y % 4 === 1 && x > 1 && x < width - 2 - (y % 3) * 3;
      pixels.set(y < 4 ? [70, 90, 160, 255] : isText ? [150, 150, 160, 255] : [245, 245, 240, 255], (y * width + x) * 4);
    }
  }
  await mkdir(join(cwd, PICTURES_FOLDER), { recursive: true });
  await writeFile(join(cwd, PICTURES_FOLDER, `${name}.png`), png({ width, height, pixels }, 10));
  return { file: `${name}.png`, caption: `The page on a ${name}` };
}
const drawPages = async (cwd: string) => [await drawPage(cwd, "phone", 24, 48), await drawPage(cwd, "desktop", 72, 45)];

type Step = (state: ActivityState, detail?: string | null) => Promise<void>;

/** Returns what they say at the end, if anybody reads that. */
async function play(request: RunRequest, step: Step): Promise<string | void> {
  if (request.role === TECH) return support(request, step);
  const { prompt, cwd } = request;
  const has = (trigger: string) => prompt.includes(`[${trigger}]`);
  const tool = (name: string) => request.tools.find((candidate) => candidate.name === name);
  const call = async (name: string, input: Record<string, unknown>) => {
    const found = tool(name);
    if (!found) throw new Error(`The fake agent has no tool ${name}.`);
    await step("talking", null);
    await found.handler(input);
  };
  const alreadyAnswered = prompt.includes("The owner: ");
  const [, card, heading] = prompt.match(/^## Card (\d+): (.+)$/m) ?? [];
  const title = heading?.replace(/\[[\w-]+\]/g, "").trim() || "the card";
  /** What checkers and those who make mock-ups leave behind. The server must not keep it. */
  const leave = (name: string) => writeFile(join(cwd, name), "Somebody was here\n");

  if (tool("pass_on")) {
    await step("reading", "Reading README.md");
    if (has("limit")) {
      request.onUsageLimit({ type: "five_hour", utilization: 1, resetsAt: Date.now() + 10_000, rejected: true, usingOverage: false });
      throw new Stop("rate_limited");
    }
    if (has("ask") && !alreadyAnswered) {
      return call("ask_owner", { question: "Should this work for everyone, or only for signed-in people? I'd suggest everyone.", bubble: "Quick one for the boss!" });
    }
    return call("pass_on", { mockup: has("mockup"), builder: has("mockup") ? "uiux" : "developer", bubble: "One card, fresh from the board." });
  }

  if (tool("submit_mockup")) {
    await step("typing", "Drawing the page");
    await leave("mockup-scratch.html");
    if (/owner(?: answered your question)?:\s+looks good/i.test(prompt)) {
      return call("finish_mockup", { agreed: "One page with a bar at the top and the text below it.", bubble: "The boss likes it!" });
    }
    return call("submit_mockup", {
      text: `This is how **${title}** could look: a bar at the top, and the text below it.\n\nIs that what you had in mind?`,
      pictures: await drawPages(cwd),
      bubble: "Ta-da! What do you think?",
    });
  }

  if (tool("submit_work")) {
    if (has("error")) throw new Error("The fake developer tripped over a cable.");
    if (has("silent")) return;
    if (has("ask-dev") && !alreadyAnswered) {
      return call("ask_owner", { question: "Should old entries get it too, or only new ones? I'd do all of them.", bubble: "Psst, got a second?" });
    }
    const conflicts = [...prompt.matchAll(/^- `(.+)`$/gm)].map((match) => match[1]!);
    if (conflicts.length) {
      for (const file of conflicts) {
        await step("typing", `Resolving ${file}`);
        const text = await readFile(join(cwd, file), "utf8");
        await writeFile(join(cwd, file), text.replace(/^(<{7} .*|={7}|>{7} .*)\n/gm, ""));
      }
    } else {
      const name = has("conflict") ? "shared.txt" : `card-${card}.txt`;
      const file = join(cwd, "fake-work", name);
      await step("typing", `Editing fake-work/${name}`);
      await mkdir(join(cwd, "fake-work"), { recursive: true });
      const before = await readFile(file, "utf8").catch(() => "");
      await writeFile(file, `${before}${title}: card ${card}, version ${before.split("\n").length}\n`);
      if (has("hang")) while (true) await step("typing", `Still editing ${name}`).then(() => pause(50, request.signal));
    }
    await step("running", "Running the tests");
    const pictures = request.role === "uiux" ? await drawPages(cwd) : [];
    return call("submit_work", { summary: `**${title}** is ready.\n\nLook in \`fake-work/\` to see it.`, pictures, bubble: "Done and dusted!" });
  }

  if (tool("submit_review")) {
    const firstLook = !prompt.includes("## What was found before");
    const [trigger, doing, finding, line] = {
      reviewer: ["fail-review", "Reading the changes", { what: "The file says the same thing twice.", where: "fake-work/", how: "Read in the code.", instead: "Say it once." }, "Not a line too many."],
      qa: ["fail-qa", "Running the tests", { what: "The file is there, but the text is wrong.", where: "fake-work/", how: "Opened the file and read it.", instead: "Write what the card says." }, "Can't break it. Annoying."],
    }[request.role as Checker] as [string, string, Finding, string];
    await step("running", doing);
    await leave(`${request.role}-scratch.txt`);
    const isWrong = has(`${trigger}-forever`) || (has(trigger) && firstLook);
    return call("submit_review", { findings: isWrong ? [finding] : [], looked: "Opened every file and ran the tests.", bubble: isWrong ? "Found one!" : line });
  }

  if (tool("reply")) {
    await step("reading", "Looking it up");
    if (tool("create_card") && has("card")) {
      await call("create_card", { title: "Something the owner said", body: "They want it soon." });
      return call("reply", { message: "It's on the board.", bubble: "One card, coming up!" });
    }
    return call("reply", { message: "Yes, go with the simplest version.", bubble: "Good question!" });
  }
  if (tool("submit_theme")) {
    await step("reading", "Reading README.md");
    // A wish isn't repeated when the designer gets another try, but it only ever fails because of one.
    if (has("error") || prompt.startsWith("The last turn was cut off by an error.")) throw new Error("The fake designer fell off the ladder.");
    return call("submit_theme", { ...EXAMPLE_THEME });
  }
  throw new Error("The fake agent doesn't know this job.");
}

/** The basement's tech: looks at the Mac with the tools, and answers with what they say. */
async function support(request: RunRequest, step: Step): Promise<string> {
  // Only the newest words, not what was said before.
  const words = request.prompt.slice(request.prompt.indexOf("<owner_message"));
  const has = (trigger: string) => words.includes(`[${trigger}]`);
  const use = async (name: string, input: Record<string, unknown> = {}) => {
    await step("talking");
    const answer = JSON.parse(await request.tools.find((tool) => tool.name === name)!.handler(input));
    await step("thinking");
    return answer;
  };
  const gb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)} GB`;
  const outcome = ({ ran, waiting, refused }: { ran?: { untrusted: { title: string } }; waiting?: { answeredIn: string[]; untrusted: { title: string } }[]; refused?: { untrusted: { what: string; why: string } }[] }) =>
    [
      ran && `${ran.untrusted.title}: done.`,
      ...(waiting ?? []).map(({ answeredIn, untrusted }) => `**${untrusted.title}** waits for your yes, ${answeredIn.length > 1 ? "here or on Discord" : "in the basement"}.`),
      ...(refused ?? []).map(({ untrusted }) => `I can't: ${untrusted.what}. ${untrusted.why}`),
    ].filter(Boolean).join("\n\n");

  if (has("limit")) {
    request.onUsageLimit({ type: "five_hour", utilization: 1, resetsAt: Date.now() + 10_000, rejected: true, usingOverage: false });
    throw new Stop("rate_limited");
  }
  if (has("error")) throw new Error("The fake tech tripped over a cable.");
  if (has("hang")) while (true) await step("thinking").then(() => pause(50, request.signal));
  if (!request.prompt.includes("<owner_message")) {
    const { status, order, untrusted } = JSON.parse(/<basement_event [^>]*>(.*)<\/basement_event>/.exec(request.prompt)![1]!);
    await use("approval_status", { order });
    return `${untrusted.title}: ${status === "done" ? "that worked" : "that didn't work"}. I had a look, and all is quiet.`;
  }
  const [, named] = /\[quit ([\w.-]+)\]/.exec(words) ?? [];
  if (named || has("quit")) {
    const { processes } = await use("processes_top", { by_app: true, include_system: false, limit: 50 });
    const bundleId = named ?? processes.find((one: { protected: boolean; kind: string; untrusted: { bundleId: string | null } }) => one.kind === "app" && !one.protected && one.untrusted.bundleId)?.untrusted.bundleId;
    return bundleId ? outcome(await use("app_quit", { bundleId, reason: "You asked for it." })) : "No app is open that I could quit.";
  }
  if (has("clean")) {
    const { reclaimable } = await use("storage_reclaimable");
    const found = reclaimable.find((one: { chooseItems?: boolean; onlyCounted?: string; bytes: number }) => !one.chooseItems && !one.onlyCounted && one.bytes > 0);
    return found ? outcome(await use("storage_clean", { categoryIds: [found.category], reason: `Frees ${gb(found.bytes)}.` })) : "The shelves are tidy already.";
  }
  const { headline, biggest } = await use("system_snapshot");
  if (/disk|space|full|storage/i.test(words)) {
    const { free, reclaimable } = await use("storage_overview");
    return `${gb(free)} are free, and there are ${reclaimable.length} kinds of space to look at.`;
  }
  const [first] = biggest as { memoryBytes: number; untrusted: { name: string } }[];
  return `${headline}.${first ? ` The biggest program is ${first.untrusted.name}, with ${gb(first.memoryBytes)}.` : ""} Nothing beeps.`;
}
