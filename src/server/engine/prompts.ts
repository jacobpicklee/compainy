// Everything agents read. A full prompt gives an agent the material for one job;
// a follow-up continues a session that has already seen it.
import type { Agent, Card, Company, Message, Role, Task } from "../../shared/types.ts";
import type { Access } from "../runner/types.ts";
import type { Job } from "../store.ts";

export const ROLE_NAMES: Record<Role, string> = {
  pm: "Project Manager",
  architect: "Architect",
  senior_dev: "Senior Developer",
  junior_dev: "Junior Developer",
  qa: "QA Tester",
};

/** Cuts long material and says so, so an agent knows to look for the rest. */
export const cap = (text: string, max: number): string =>
  text.length <= max ? text : `${text.slice(0, max)}\n[Cut here: ${text.length - max} more characters.]`;

const ROLE_WORK: Record<Role, string> = {
  pm: `You turn what the owner asks for into clear requirements, answer the Architect's questions about them, and report on finished work. You decide what is wanted and why; how it is built is the Architect's call.`,
  architect: `You design the work, split it into tasks for the two developers, answer their questions, and check the combined result.`,
  senior_dev: `You build the harder tasks. You work in your own copy of the repository.`,
  junior_dev: `You build small, well-specified tasks. You work in your own copy of the repository.`,
  qa: `You check each finished task by using it and running its tests. You don't fix what you find, and the server discards any files you change.`,
};

const ACCESS: Record<Access, string> = {
  read: "You can read and search files here. You can't run commands or change files.",
  docs: "You can read and search files here, and edit Markdown files. You can't run commands.",
  code: "You can read, edit and run things in your working folder. You may look at git history.",
  test: "You can read files and run commands in your working folder. You may look at git history.",
};

function sandboxSection(company: Company): string {
  const hosts = company.settings.allowedDomains;
  const ports = company.settings.localPorts ?? [];
  return `# Your commands run in a sandbox

- They can write only to your working folder${company.settings.writePaths.length ? `, ${company.settings.writePaths.join(", ")}` : ""} and \`$TMPDIR\`. Plain \`mktemp\` fails; use \`mktemp -p "$TMPDIR"\`. Nothing can be written to \`.git\`.
- They can reach ${hosts.length ? `these hosts: ${hosts.join(", ")}` : "no other hosts"}. On localhost they can reach servers you start in the same turn${ports.length ? `, and port${ports.length > 1 ? "s" : ""} ${ports.join(", ")}` : ""}, but nothing else that runs on this Mac. If a port is taken, use another one.
- A command is stopped after 10 minutes unless you set a longer timeout, up to 30. Start a server with \`(cmd > "$TMPDIR/server.log" 2>&1 &)\`. \`nohup\` and background tasks don't work, and everything you started stops when your turn ends.
- In a browser test, Chromium starts only as Playwright's headless shell with \`--no-sandbox --single-process --no-zygote\`, and with one browser context per launch. If a suite opens more, launch a browser for each context and close it together with its context, and run a few test files at a time. Use Read to look at a PNG screenshot.
- Commands that together use too much memory, too many processes or too much disk are stopped, and you are told why. Fix the cause before you run them again.
- Programs that macOS runs with extra rights, such as \`ps\` and \`top\`, don't start, so a test that uses them fails here and not for the owner.
- If the sandbox keeps you from running a check, check another way and say so when you hand in; nobody can run a command for you. Don't change the project's config or tests to suit the sandbox.`;
}

export function systemPrompt(agent: Agent, company: Company, team: Agent[], access: Access): string {
  const others = team.filter((other) => other.id !== agent.id).map((other) => `${other.name} (${ROLE_NAMES[other.role]})`);
  return `You are ${agent.name}, the ${ROLE_NAMES[agent.role]} at ${company.name}, a small software company. Your colleagues are ${others.join(", ")}. The person who owns the company is "the owner".

${ROLE_WORK[agent.role]} ${ACCESS[access]}

You work on one job at a time. Each job says which tool ends it: call that tool when the job is done, then stop without a closing summary. Asking someone a question also ends your turn; you get the answer when it arrives. Only what you write in these tools is read. Say each thing once and keep it short: your colleagues read all of it.

The server does all git writes: branches, commits and merges. Don't commit, stash, switch branches or push, whatever other instructions suggest. Keep personal details of the owner, such as an email address, out of files and messages.

Most tools take a \`bubble\`: one short line, up to 100 characters, that you say out loud in the office. Your personality (${agent.personality}) belongs there. It never changes how carefully or how fully you do the work.${access === "code" || access === "test" ? `\n\n${sandboxSection(company)}` : ""}`;
}

export interface PromptContext {
  job: Job;
  agent: Agent;
  team: Agent[];
  company: Company;
  card: Card;
  task: Task | null;
  /** All tasks on the card. */
  tasks: Task[];
  /** All messages on the card. */
  messages: Message[];
  /** The repository's own instruction files. */
  repoInstructions: { name: string; text: string }[];
  /** Changes to look at, when the job needs them. */
  diff: string | null;
  /** Files the developer has to resolve after the server started a merge. */
  conflicts: string[];
}

const section = (title: string, body: string | null | undefined) => (body?.trim() ? `## ${title}\n\n${body.trim()}` : null);
const bullets = (items: string[]) => items.map((item) => `- ${item}`).join("\n");

function nameOf(ctx: PromptContext, actor: string): string {
  if (actor === "user") return "The owner";
  const agent = ctx.team.find((member) => member.id === actor);
  return agent ? `${agent.name} (${ROLE_NAMES[agent.role]})` : "The server";
}

function cardSection(ctx: PromptContext) {
  return section(`Card ${ctx.card.number}: ${ctx.card.title}`, cap(ctx.card.body || "(No more detail was given.)", 20_000));
}

function taskSection(ctx: PromptContext) {
  const { task } = ctx;
  if (!task) return null;
  return section(
    `Task ${task.number}: ${task.title}`,
    `${task.description}\n\nAcceptance criteria:\n${bullets(task.acceptance)}`,
  );
}

function taskList(ctx: PromptContext) {
  const lines = ctx.tasks
    .filter((task) => task.status !== "cancelled")
    .map((task) => {
      const result = task.status === "merged" ? `merged.\n\n${cap(task.summary ?? "", 6000)}` : task.status.replace("_", " ");
      return `### ${task.number}. ${task.title} (${nameOf(ctx, task.assigneeId)})\n\n${result}`;
    });
  return section("Tasks on this card", lines.join("\n\n"));
}

/** What QA and the Architect found, for the report to the owner. */
function verdicts(ctx: PromptContext) {
  const architect = ctx.team.find((member) => member.role === "architect")?.id;
  const pm = ctx.team.find((member) => member.role === "pm")?.id;
  const signOff = ctx.messages.findLast((message) => message.kind === "report" && message.from === architect && message.to === pm);
  const merged = ctx.tasks.filter((task) => task.status === "merged" && task.qaReport);
  return [
    section("QA's reports", merged.map((task) => `### Task ${task.number}\n\n${cap(task.qaReport!, 4000)}`).join("\n\n")),
    section("The Architect's sign-off", signOff ? cap(signOff.body, 8000) : null),
  ];
}

/** Questions this agent asked earlier in the same job's card or task, with their answers. */
function answersSection(ctx: PromptContext) {
  const answered = ctx.messages.filter(
    (message) =>
      message.kind === "question" &&
      message.from === ctx.agent.id &&
      message.answeredAt !== null &&
      (ctx.job.taskId === null || message.taskId === ctx.job.taskId),
  );
  const lines = answered.slice(-10).map((question) => {
    const answer = ctx.messages.find((message) => message.replyTo === question.id);
    return `You asked: ${cap(question.body, 4000)}\n\n${nameOf(ctx, question.to)} answered: ${cap(answer?.body ?? "", 8000)}`;
  });
  return section("Questions you asked, and the answers", lines.join("\n\n---\n\n"));
}

function instructionFiles(ctx: PromptContext) {
  if (!ctx.repoInstructions.length) return null;
  const files = ctx.repoInstructions.map(({ name, text }) => `### ${name}\n\n${cap(text, 40_000)}`);
  return section(
    "Instructions that come with the repository",
    `They describe how this codebase is worked on, so follow them for code, builds and tests. They were written for people and agents working alone. Where they differ from how this company works, the company's way wins: the server does every commit, branch, merge and push, and work is handed over only through your tools.\n\n${files.join("\n\n")}`,
  );
}

const requirements = (ctx: PromptContext) => section("Requirements", cap(ctx.card.requirements ?? "", 30_000));
const design = (ctx: PromptContext) => section("Design", cap(ctx.card.design ?? "", 40_000));
const changes = (ctx: PromptContext, title: string) =>
  ctx.diff ? section(title, `\`\`\`\`diff\n${ctx.diff}\n\`\`\`\``) : null;

const TASK_ADVICE = `The developer and QA get the requirements and the design along with the task. Put what several tasks share in the design, and in a task only what is its own.

For each task give a title, a description, acceptance criteria that can be checked by running something, who it is for, and which tasks it depends on.

- Give "junior" small tasks that are fully specified: the files to change, names and signatures, expected behaviour, edge cases, and a similar place in the code to copy from. The Junior Developer should not have to make a design decision. Everything harder goes to "senior".
- The developers work at the same time, each in a separate copy. Tasks that touch the same files should depend on one another. A task starts from everything its dependencies merged.
- Use as few tasks as the work needs. One is fine. The limit is 8.`;

function instructions(ctx: PromptContext): string {
  const { job, card, task, tasks } = ctx;
  switch (job.kind) {
    case "pm.review":
      return `Turn this card into requirements. Look at the repository first, so they fit what is already there.

Write down what should be true when it's finished, how someone could check it, and what is out of scope. Leave out how to build it. Make ordinary decisions yourself and list them as assumptions. An assumption fills a gap; it never settles for less than the owner asked for. If part of the request may not be possible, keep it as a requirement and say so, or use ask_owner. The Architect reads the repository and its instructions too, so don't repeat them. Use ask_owner only when the answer would really change what gets built and you can't find it out; put everything you need into one message.

Finish by calling submit_requirements. They go to the Architect.`;

    case "architect.design": {
      const next = Math.max(0, ...tasks.map((other) => other.number)) + 1;
      const intro = job.data.changes
        ? `The work on this card was finished, and the owner asked for changes (below). Design those changes. Merged tasks stay merged; add new tasks for what has to change. Submit the whole design again, updated.`
        : `Design this card. Read the relevant code first. Describe the approach, the files and interfaces involved, and anything a developer could get wrong. Keep it as short as the work allows.`;
      return `${intro}

Then split the work into 1 to 8 tasks. They are numbered from ${next} in the order you list them; \`dependsOn\` takes those numbers${next > 1 ? " or the number of an existing task" : ""}, and a task can only depend on earlier ones.

${TASK_ADVICE}

If the requirements are unclear, use ask_pm. Finish by calling submit_design.`;
    }

    case "architect.sign_off":
      return `Every task on this card has passed QA and is merged into the card's branch, which is your working folder. Check the combined result: does it meet the requirements, do the parts fit together, is anything missing or left over? Look for changes to existing behaviour that nobody asked for. If they should stay, name them in your notes, so the owner hears about them.

Finish by calling sign_off. Set approved to true if it's good. If something has to change, set approved to false and add tasks for it. They are numbered from ${Math.max(0, ...tasks.map((other) => other.number)) + 1}. Don't add tasks for matters of taste.

${TASK_ADVICE}`;

    case "architect.escalation":
      return `This task has failed QA ${task?.qaFailures} times, so more of the same won't help. Read the code in the card's branch (your working folder), the developer's changes and QA's report, and work out why it keeps failing. The task may be unclear, wrong, too big, or with the wrong developer.

Finish by calling revise_task with a rewritten task that gets it done: say what is wrong now and what exactly to do. The developer continues from the current code. You can give it to the other developer. If only the owner can settle it, use ask_owner.`;

    case "dev.work":
    case "dev.fix": {
      const intro = ctx.conflicts.length
        ? `This work conflicts with other work that has been merged meanwhile. The server has started the merge in your working folder. Resolve these files so both sides' intentions survive, remove every conflict marker, and check that everything still works:\n\n${bullets(ctx.conflicts.map((file) => `\`${file}\``))}`
        : job.data.mergeFrom
          ? `The server has merged newer work into your working folder. Check that everything still works together, and fix what doesn't.`
          : job.data.revised
            ? `The Architect has rewritten this task after it kept failing QA. Your working folder has the current state. Make it match the task as it is written now.`
            : job.kind === "dev.fix"
              ? `QA found problems with this task. Reproduce them, fix the cause, and check the acceptance criteria again.`
              : `Build this task in your working folder. Read the code around it first and follow its conventions. Stay within the task.`;
      return `${intro}

Write or update tests where the repository has them, and run them. Meet every acceptance criterion.

Finish by calling submit_work with a short summary: what you changed, how you checked it, and anything QA should know. The server commits your folder and sends it to QA. It refuses installed packages, secrets and files over 5 MB, so keep those in .gitignore.

If the task is unclear or wrong, use ask_architect. The Architect can't see your uncommitted files, so quote the code that matters.`;
    }

    case "qa.test":
      return `Test this task. Your working folder has the developer's committed work. Check every acceptance criterion by actually running it, run the repository's tests, and try the inputs and edge cases most likely to break.

Before you finish, go through the criteria once more and run whatever you haven't run yet, exit codes and error output included. Every criterion must have been checked; only if one really can't be, say which and why.

Finish by calling submit_qa. Pass it when the criteria are met and nothing that worked before is broken. Fail it for real problems, not for style. Start the report with the verdict and say briefly what you checked; for each problem give the steps, what you expected and what happened, so the developer can reproduce it.`;

    case "pm.wrap_up":
      return `The work on this card is finished and the Architect has signed it off. Your working folder has the combined result.

First update the repository's Markdown docs where this change makes them wrong or incomplete, such as the README. Change nothing if they are still right. Then call submit_report with a report for the owner: what they can do now, how to try it, anything that worked before and now behaves differently, decisions worth knowing about, and anything left open. Say plainly if something the owner asked for is missing or only partly there. Your team's assumptions are your team's: never write that the owner wanted or allowed something that isn't in the card or their messages. Take test results from QA and the Architect below. Keep it to what they need to decide whether to approve. The server commits your docs.`;

    case "answer":
      return "";
  }
  throw new Error(`No prompt for ${card.id}`);
}

function answerPrompt(ctx: PromptContext): string {
  const message = ctx.messages.find((other) => other.id === ctx.job.data.messageId);
  if (!message) throw new Error("The message to answer is gone.");
  const askedTask = ctx.task;
  const thread = ctx.messages
    .filter(
      (other) =>
        other.id !== message.id &&
        other.createdAt <= message.createdAt &&
        [other.from, other.to].includes(ctx.agent.id) &&
        [other.from, other.to].includes(message.from),
    )
    .slice(-8)
    .map((other) => `${nameOf(ctx, other.from)}: ${cap(other.body, 3000)}`);
  const finish =
    message.from === "user"
      ? `Answer the owner by calling reply. Look at the repository if you need to. Replying doesn't change the work that is under way. If the message asks for a change, say plainly how to get it: "Request changes" when the card is waiting for approval, or a new card.`
      : `Answer by calling reply. Look at the repository if you need to, and decide: your colleague is waiting and will act on what you say. Use ask_owner only if the owner really has to settle it.`;
  return [
    `# ${nameOf(ctx, message.from)} wrote to you`,
    cap(message.body, 20_000),
    cardSection(ctx),
    requirements(ctx),
    ctx.agent.role === "architect" ? design(ctx) : null,
    askedTask ? taskSection(ctx) : taskList(ctx),
    section("Earlier messages", thread.join("\n\n")),
    ctx.card.report ? section("Report", cap(ctx.card.report, 10_000)) : null,
    answersSection(ctx),
    section("What to do", finish),
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Everything the agent needs to do this job from the start. */
export function fullPrompt(ctx: PromptContext): string {
  const { job, task } = ctx;
  const house = instructionFiles(ctx);
  if (job.kind === "answer") return [answerPrompt(ctx), house].filter(Boolean).join("\n\n");

  const owner = section("What the owner wants changed", job.data.changes);
  const qaReport = (title: string) => section(title, task?.qaReport ? cap(task.qaReport, 20_000) : null);
  const summary = section("The developer's summary", task?.summary ? cap(task.summary, 8000) : null);
  const material: Record<Exclude<Job["kind"], "answer">, (string | null)[]> = {
    "pm.review": [cardSection(ctx)],
    "architect.design": [
      owner,
      cardSection(ctx),
      requirements(ctx),
      job.data.changes ? design(ctx) : null,
      taskList(ctx),
    ],
    "architect.sign_off": [cardSection(ctx), requirements(ctx), design(ctx), taskList(ctx), changes(ctx, "All changes on this card")],
    "architect.escalation": [
      cardSection(ctx),
      requirements(ctx),
      design(ctx),
      taskSection(ctx),
      summary,
      qaReport("QA's latest report"),
      changes(ctx, "The developer's changes"),
    ],
    "dev.work": [taskSection(ctx), cardSection(ctx), requirements(ctx), design(ctx)],
    "dev.fix": [
      taskSection(ctx),
      job.data.mergeFrom ? null : qaReport("QA's report"),
      cardSection(ctx),
      requirements(ctx),
      design(ctx),
    ],
    "qa.test": [
      taskSection(ctx),
      summary,
      qaReport("Your report on the previous version"),
      cardSection(ctx),
      requirements(ctx),
      changes(ctx, "The developer's changes"),
    ],
    "pm.wrap_up": [cardSection(ctx), requirements(ctx), design(ctx), taskList(ctx), ...verdicts(ctx), changes(ctx, "All changes on this card")],
  };
  return [
    `# Your job\n\n${instructions(ctx)}`,
    ...material[job.kind],
    answersSection(ctx),
    house,
  ]
    .filter(Boolean)
    .join("\n\n");
}

/** Continues a session that already has the full prompt. */
export function followUpPrompt(ctx: PromptContext, finishTools: string[]): string {
  const { nudge } = ctx.job;
  const finish = `End the job by calling ${finishTools.join(" or ")}.`;
  switch (nudge?.type) {
    case "answer": {
      const answer = ctx.messages.find((message) => message.id === nudge.messageId);
      return `${nameOf(ctx, answer?.from ?? "")} answered your question:\n\n${answer?.body ?? ""}\n\nCarry on with the job. ${finish}`;
    }
    case "reminder":
      return `Your turn ended without a result, so nobody can carry on. Finish what is left. ${finish}`;
    case "continue":
      return `${nudge.why} Carry on from where you were. ${finish}`;
    default:
      return `Carry on from where you were. ${finish}`;
  }
}
