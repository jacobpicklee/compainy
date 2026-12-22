// Pretend agents for `bun run dev:fake` and the tests. Every role does its job by
// calling the tools it is given, and developers really change files.
//
// Put these in a card's title or text to see the less ordinary paths:
//   [ask]              the PM asks the owner a question first
//   [ask-architect]    each developer asks the Architect a question first
//   [fail-qa]          QA fails each task once
//   [fail-qa-forever]  QA fails every time: the Architect rewrites the task, then the owner is asked
//   [fail-review]      the Code Reviewer sends each task back once
//   [fail-review-forever]  the Code Reviewer never approves: the Architect settles it
//   [insecure]         InfoSec finds something once
//   [mockup]           the PM wants a mock-up, and the UI/UX Engineer gets a task. They show
//                      another one until the owner's answer starts with "Looks good"
//   [bug]              the PM says it is a bug, and QA makes it happen before the design
//   [add-task]         the Architect adds a task at sign-off
//   [limit]            the PM's first turn hits a plan limit that resets after 10 seconds
//   [card]             said to the PM: they add a card. Said to Muse: idea 1, or the one that is
//                      named ("idea 3"), becomes one
//   [pass]             said to Muse: they pass on that idea
//   [ideas]            said to Muse: they suggest more
//   [conflict]         both developers change the same line, so the second merge conflicts
//   [silent]           developers end their turns without handing anything in
//   [error]            developers' turns crash. In a wish for the office, the designer's do
//   [hang]             developers never finish (cancel the card to stop them)
//
// The Coach suggests something when the Code Reviewer or QA has sent work back ([fail-review],
// [fail-qa]). Otherwise they only say how the week went.
//
// The text is only in a job's full prompt, not in follow-ups, so "ask first" and
// "hit a limit" happen once per job without the fake remembering anything.
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { ActivityState } from "../../shared/types.ts";
import { EXAMPLE_THEME } from "../example-theme.ts";
import { PICTURES_FOLDER } from "../pictures.ts";
import { png } from "../png.ts";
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
  const alreadyAnswered = prompt.includes("## Questions you asked, and the answers");
  const title = prompt.match(/^## Card \d+: (.+)$/m)?.[1]?.replace(/\[[\w-]+\]/g, "").trim() || "the card";

  if (tool("submit_requirements")) {
    await step("reading", "Reading README.md");
    if (has("limit")) {
      request.onUsageLimit({ type: "five_hour", utilization: 1, resetsAt: Date.now() + 10_000, rejected: true, usingOverage: false });
      throw new Stop("rate_limited");
    }
    if (has("ask") && !alreadyAnswered) {
      return call("ask_owner", { question: "Should this work for everyone, or only for signed-in people? I'd suggest everyone.", bubble: "Quick one for the boss!" });
    }
    return call("submit_requirements", {
      requirements: `**Goal:** ${title}\n\n- It works as described on the card\n- It is covered by a check\n\n**Out of scope:** anything else`,
      mockup: has("mockup"),
      bug: has("bug"),
      bubble: "Requirements, fresh from the oven.",
    });
  }

  if (tool("submit_mockup")) {
    await step("typing", "Drawing the page");
    // Like QA, they leave things behind that the server must not keep.
    await writeFile(join(cwd, "mockup-scratch.html"), "The UI/UX Engineer was here\n");
    if (/ answered(?: your question)?:\s+looks good/i.test(prompt)) {
      return call("finish_mockup", { agreed: "One page with a bar at the top and the text below it.", bubble: "The boss likes it!" });
    }
    return call("submit_mockup", {
      text: `This is how **${title}** could look: a bar at the top, and the text below it.\n\nIs that what you had in mind?`,
      pictures: await drawPages(cwd),
      bubble: "Ta-da! What do you think?",
    });
  }

  if (tool("submit_reproduction")) {
    await step("running", "Making the bug happen");
    await writeFile(join(cwd, "reproduce-scratch.txt"), "QA was here\n");
    return call("submit_reproduction", { reproduced: true, report: "1. Open the page\n2. Press the button\n\nNothing happens.", bubble: "Gotcha, little bug!" });
  }

  if (tool("submit_design")) {
    await step("reading", "Looking through src/");
    const first = Number(prompt.match(/They are numbered from (\d+)/)?.[1] ?? 1);
    return call("submit_design", {
      design: `A small module for the core and another that uses it.\n\nBoth live in \`fake-work/\`.`,
      tasks: [
        { title: "Build the core", description: "Add the core module.", acceptance: ["The module exists"], assignee: "senior", dependsOn: [] },
        {
          title: "Add the page text",
          description: "Add the text in its own file.",
          acceptance: ["The text exists"],
          assignee: has("mockup") && prompt.includes('"uiux"') ? "uiux" : "junior",
          dependsOn: has("conflict") ? [] : [first],
        },
      ],
      bubble: "Two boxes and an arrow. Beautiful.",
    });
  }

  if (tool("sign_off")) {
    await step("reading", "Checking the combined result");
    const tasks = Number(prompt.match(/They are numbered from (\d+)/)?.[1] ?? 1) - 1;
    if (has("add-task") && tasks <= 2) {
      return call("sign_off", {
        approved: false,
        notes: "One loose end.",
        tasks: [{ title: "Tie up the loose end", description: "Add the missing note.", acceptance: ["The note exists"], assignee: "junior" }],
        bubble: "Nearly. One more thing.",
      });
    }
    return call("sign_off", { approved: true, notes: "The parts fit together.", bubble: "Ship-shape." });
  }

  if (tool("revise_task")) {
    await step("reading", "Reading QA's report");
    return call("revise_task", {
      description: "Do it again, with the steps spelled out: write the file, then check it.",
      acceptance: ["The file exists"],
      bubble: "Let me put that more clearly.",
    });
  }

  if (tool("submit_work")) {
    if (has("error")) throw new Error("The fake developer tripped over a cable.");
    if (has("silent")) return;
    if (has("ask-architect") && !alreadyAnswered) {
      return call("ask_architect", { question: "Should the module have a default export?", bubble: "Psst, got a second?" });
    }
    const conflicts = [...prompt.matchAll(/^- `(.+)`$/gm)].map((match) => match[1]!);
    if (conflicts.length) {
      for (const file of conflicts) {
        await step("typing", `Resolving ${file}`);
        const text = await readFile(join(cwd, file), "utf8");
        await writeFile(join(cwd, file), text.replace(/^(<{7} .*|={7}|>{7} .*)\n/gm, ""));
      }
    } else {
      const task = prompt.match(/^## Task (\d+)/m)?.[1] ?? "x";
      const name = has("conflict") ? "shared.txt" : `task-${task}-${cwd.split("/").pop()}.txt`;
      const file = join(cwd, "fake-work", name);
      await step("typing", `Editing fake-work/${name}`);
      await mkdir(join(cwd, "fake-work"), { recursive: true });
      const before = await readFile(file, "utf8").catch(() => "");
      await writeFile(file, `${before}${title}: task ${task}, version ${before.split("\n").length}\n`);
      if (has("hang")) while (true) await step("typing", `Still editing ${name}`).then(() => pause(50, request.signal));
    }
    await step("running", "Running the tests");
    const pictures = request.role === "uiux" ? await drawPages(cwd) : [];
    return call("submit_work", { summary: "Wrote the file and checked it.", pictures, bubble: "Done and dusted!" });
  }

  if (tool("submit_review")) {
    await step("reading", "Reading the changes");
    const firstLook = !prompt.includes("## Your previous review");
    const approved = !(has("fail-review-forever") || (has("fail-review") && firstLook));
    return call("submit_review", {
      approved,
      findings: approved ? [] : [{ where: "fake-work/", problem: "The file says the same thing twice.", instead: "Say it once." }],
      bubble: approved ? "Not a line too many." : "This could be half as long.",
    });
  }

  if (tool("settle_review")) {
    await step("reading", "Reading the review");
    return call("settle_review", { bubble: "It's fine as it is, you two." });
  }

  if (tool("submit_security")) {
    await step("running", "Trying to break in");
    // Like QA, they leave things behind that the server must not keep.
    await writeFile(join(cwd, "security-scratch.txt"), "InfoSec was here\n");
    const isHole = has("insecure") && !prompt.includes("Close the security holes");
    return call("submit_security", {
      blocking: isHole ? [{ title: "Anybody can sign in", where: "fake-work/", attack: "Leave the password empty and press Enter.", fix: "Check the password." }] : [],
      notes: "Looked at sign-in and at what visitors can send.",
      bubble: isHole ? "The back door is wide open!" : "Locked up tight.",
    });
  }

  if (tool("submit_qa")) {
    await step("running", "Running the tests");
    // QA leaves things behind; the server must not keep them.
    await writeFile(join(cwd, "qa-scratch.txt"), "QA was here\n");
    const firstLook = !prompt.includes("## Your report on the previous version");
    const passed = !(has("fail-qa-forever") || (has("fail-qa") && firstLook));
    return call("submit_qa", {
      passed,
      report: passed ? "Everything on the list works." : "The file is there, but the text is wrong.\n\n1. Open the file\n2. Read it",
      bubble: passed ? "Can't break it. Annoying." : "Found one!",
    });
  }

  if (tool("submit_report")) {
    await step("typing", "Editing FAKE-NOTES.md");
    const before = await readFile(join(cwd, "FAKE-NOTES.md"), "utf8").catch(() => "# Notes\n");
    if (!before.includes(`- ${title}\n`)) await writeFile(join(cwd, "FAKE-NOTES.md"), `${before}- ${title}\n`);
    return call("submit_report", { report: `**${title}** is ready.\n\nLook in \`fake-work/\` to see it.`, bubble: "Drumroll, please." });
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
    const isSentBack = /: (the Code Reviewer|QA) sent it back/.test(prompt);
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
