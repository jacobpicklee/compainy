// Pretend agents for `bun run dev:fake` and the tests. Every role does its job by
// calling the tools it is given, and developers really change files.
//
// Put these in a card's title or text to see the less ordinary paths:
//   [ask]              the PM asks the owner a question first
//   [ask-dev]          the developer does
//   [fail-qa]          QA finds something the first time
//   [fail-review]      the Code Reviewer finds something the first time
//   [fail-review-forever]  the Code Reviewer always does: the owner gets the card with what is open
//   [insecure]         InfoSec finds something the first time, if there is one
//   [mockup]           the PM wants a mock-up, and the UI/UX Engineer builds the card. They show
//                      another one until the owner's answer starts with "Looks good"
//   [limit]            the PM's first turn hits a plan limit that resets after 10 seconds
//   [card]             said to the PM: they add a card. Said to Muse: idea 1, or the one that is
//                      named ("idea 3"), becomes one
//   [pass]             said to Muse: they pass on that idea
//   [ideas]            said to Muse: they suggest more
//   [conflict]         the developer writes fake-work/shared.txt, so two such cards conflict
//   [silent]           the developer ends their turns without handing anything in
//   [error]            the developer's turns crash. In a wish for the office, the designer's do
//   [hang]             the developer never finishes (cancel the card to stop them)
//
// The Coach suggests something when somebody has sent work back ([fail-review], [fail-qa]). Otherwise they only say how the week went.
//
// The text is only in a job's full prompt, not in follow-ups, so "ask first" and
// "hit a limit" happen once per job without the fake remembering anything.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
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
        await play(request, step);
        return result("completed");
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

async function play(request: RunRequest, step: (state: ActivityState, detail?: string | null) => Promise<void>) {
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
      infosec: ["insecure", "Trying to break in", { what: "Anybody can sign in.", where: "fake-work/", how: "Left the password empty and pressed Enter.", instead: "Check the password." }, "Locked up tight."],
    }[request.role as Checker] as [string, string, Finding, string];
    await step("running", doing);
    await leave(`${request.role}-scratch.txt`);
    const isWrong = has(`${trigger}-forever`) || (has(trigger) && firstLook);
    return call("submit_review", { findings: isWrong ? [finding] : [], looked: "Opened every file and ran the tests.", bubble: isWrong ? "Found one!" : line });
  }

  if (tool("suggest_ideas")) {
    await step("reading", "Reading README.md");
    const ideas = [
      { title: "A postcard from yesterday", summary: "The nicest thing from the day before greets you when you come back.", body: "A small card greets people with the nicest thing that happened the day before. It fits because they come back every day. They'd see it slide in, once, with a stamp on it." },
      { title: "Night mode after sunset", summary: "The colours turn warm and dark when the sun sets where you are.", body: "The colours turn warm and dark when the sun sets where you are. People use it in the evening. They'd see lamps come on one by one." },
    ];
    if (!tool("reply")) return call("suggest_ideas", { ideas, bubble: "I had the strangest dream!" });
    // Only what was said just now, because the prompt also has what was said before.
    const said = prompt.split("\n\n## ")[0]!;
    const idea = Number(said.match(/idea (\d+)/i)?.[1] ?? 1);
    if (said.includes("[ideas]")) await call("suggest_ideas", { ideas: ideas.slice(0, 1), bubble: "Ooh, how about this?" });
    if (said.includes("[card]")) await call("make_card", { idea });
    if (said.includes("[pass]")) await call("pass_on_idea", { idea, reason: "It isn't for us." });
    return call("reply", { message: "Imagine it with a little music.", bubble: "Oh, the possibilities!" });
  }

  if (tool("submit_coaching")) {
    await step("reading", "Reading README.md");
    const isSentBack = /: .+ sent it back/.test(prompt);
    return call("submit_coaching", {
      week: isSentBack ? "Work was sent back this week. With so few cards, that can be chance." : "Nothing was sent back this week.",
      suggestion: isSentBack ? { title: "Check the files' text", summary: "A test reads every file, so wrong text is caught before QA sees it.", body: "Files were handed in with the wrong text. A test that reads every file would have caught that before QA did." } : undefined,
      bubble: "Good effort, everybody!",
    });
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
