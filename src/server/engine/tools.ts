// The tools agents use to act on the company. A handler checks its input against
// the stored state, records the outcome on the job, and the engine takes it from
// there when the turn ends. Errors are written for the agent to act on.
import { z } from "zod";
import type { Message, Picture, Task } from "../../shared/types.ts";
import { keepPictures, MAX_MB, PICTURES_FOLDER, readPictures } from "../pictures.ts";
import type { OfficeTool } from "../runner/types.ts";
import type { Job, JobKind, JobResult } from "../store.ts";
import { type Engine, newMessage, type Run } from "./index.ts";
import { MAX_QUESTIONS, MAX_SECURITY_ROUNDS, MAX_SIGN_OFF_ROUNDS } from "./limits.ts";
import { REPRODUCED } from "./prompts.ts";
import { needsReview } from "./workflow.ts";

/** Nobody sees what an agent writes after its last tool call, so a summary there is wasted. */
export const STOP = "Stop here. Nothing you write now is read, so answer only \"Done\".";

export const text = (max: number) => z.string().trim().min(1).max(max);
export const bubble = text(300).describe("One short in-character line for the office, up to 100 characters.");

const DEVELOPERS = { senior: "senior_dev", junior: "junior_dev", uiux: "uiux" } as const;
type Developer = keyof typeof DEVELOPERS;

const taskInput = (assignee: z.ZodType<Developer>) => z.object({
  title: text(200),
  description: text(20_000).describe("What to build, with everything the developer needs to know."),
  acceptance: z.array(text(2000)).min(1).max(20).describe("Criteria that QA can check, one per item."),
  assignee,
  dependsOn: z
    .array(z.number().int().positive())
    .max(50)
    .default([])
    .describe("Numbers of the tasks that must be merged first."),
});
type TaskInput = z.infer<ReturnType<typeof taskInput>>;

const pictureInput = z.object({
  file: text(200).describe(`The file's name in \`${PICTURES_FOLDER}\`, like "phone.png". At most ${MAX_MB} MB.`),
  caption: text(200).describe("What it shows, in a few words."),
});

const findingInput = z.object({
  where: text(500).describe("File and line, or the name of what it is about."),
  problem: text(4000),
  instead: text(4000).describe("The smaller alternative, concretely."),
});

const holeInput = z.object({
  title: text(200),
  where: text(500).describe("File and line."),
  attack: text(8000).describe("Who could do it, step by step, and what they gain."),
  fix: text(4000).describe("What has to change."),
});

const JOB_TOOLS: Record<JobKind, string[]> = {
  "pm.review": ["submit_requirements", "ask_owner"],
  "pm.wrap_up": ["submit_report", "ask_owner"],
  "uiux.mockup": ["submit_mockup", "finish_mockup", "ask_owner"],
  "qa.reproduce": ["submit_reproduction", "ask_owner"],
  "architect.design": ["submit_design", "ask_pm", "ask_owner"],
  "architect.sign_off": ["sign_off", "ask_pm", "ask_owner"],
  "architect.escalation": ["revise_task", "ask_pm", "ask_owner"],
  "architect.settle": ["settle_review"],
  "dev.work": ["submit_work", "ask_architect"],
  "dev.fix": ["submit_work", "ask_architect"],
  "reviewer.review": ["submit_review"],
  "qa.test": ["submit_qa"],
  "infosec.check": ["submit_security", "ask_owner"],
  answer: ["reply", "ask_owner"],
};

/** Makes tools for one turn. `check` can refuse a call before anything is done. */
export const toolMaker =
  (run: Run, check: () => void = () => {}) =>
  <S extends z.ZodRawShape>(
    name: string,
    description: string,
    input: S,
    handler: (input: z.infer<z.ZodObject<S>>) => string | Promise<string>,
  ): OfficeTool => {
    const schema = z.object(input);
    return {
      name,
      description,
      input,
      handler: async (raw) => {
        run.lastSign = Date.now();
        check();
        const parsed = schema.safeParse(raw);
        if (!parsed.success) throw new Error(`${name} wasn't called correctly. ${z.prettifyError(parsed.error)}`);
        return handler(parsed.data);
      },
    } as OfficeTool;
  };
export type ToolMaker = ReturnType<typeof toolMaker>;

/** Refuses calls from a turn that shouldn't be going on any more. */
export function checkRun(engine: Engine, run: Run) {
  if (engine.isStopped) throw new Error("The server is stopping. End your turn now; you'll carry on later.");
  if (engine.running.get(run.jobId) !== run) throw new Error("This turn is already over, so the call was ignored. End your turn now.");
}

export function toolsFor(engine: Engine, run: Run, start: Job): OfficeTool[] {
  const { store } = engine;
  const card = () => engine.card(start.cardId);
  const me = store.agent(start.agentId)!;
  const pm = engine.byRole(start.companyId, "pm");
  const architect = engine.byRole(start.companyId, "architect");
  const qa = engine.byRole(start.companyId, "qa");
  const uiux = engine.hired(start.companyId, "uiux");
  const assignee: z.ZodType<Developer> = z.enum(uiux ? ["senior", "junior", "uiux"] : ["senior", "junior"]);

  const developer = (wanted: Developer) => {
    const role = DEVELOPERS[wanted];
    const agent = role === "uiux" ? engine.hired(start.companyId, role) : engine.byRole(start.companyId, role);
    if (!agent) throw new Error("The UI/UX Engineer doesn't work here any more. Give their tasks to the other developers.");
    return agent;
  };

  /** Refuses calls that are late, or come after the one that ended the job. */
  const liveJob = (): Job => {
    if (engine.isStopped) throw new Error("The server is stopping. End your turn now; you'll carry on later.");
    const job = store.job(start.id);
    if (!job || job.state === "cancelled") throw new Error("This job was cancelled. Stop working on it; nothing more is needed.");
    if (job.state !== "running" || engine.running.get(start.id) !== run) {
      throw new Error("This turn is already over, so the call was ignored. End your turn now.");
    }
    if (job.result?.type === "asked") throw new Error("You're waiting for an answer to your question. End your turn now; you'll carry on when it arrives.");
    if (job.result) throw new Error("You've already finished this job, and that result stands. End your turn now.");
    return job;
  };

  const record = (result: JobResult, patch: Partial<Job> = {}) => {
    store.updateJob(start.id, { result, ...patch });
    // The job is over, so a turn that doesn't end by itself is ended.
    setTimeout(() => run.abort.abort(), engine.graceMs).unref();
  };

  const say = (to: string, kind: Message["kind"], body: string, line: string, extra: Partial<Message> = {}) => {
    const message = newMessage({ companyId: start.companyId, cardId: start.cardId, taskId: start.taskId, from: me.id, to, kind, body, bubble: line, ...extra });
    store.putMessage(message);
    return message;
  };

  const tool = toolMaker(run);

  /** For handlers with no git work: check and change in one transaction. */
  const inTx =
    <I>(handler: (input: I, job: Job) => string) =>
    (input: I) =>
      store.tx(() => handler(input, liveJob()));

  const ask = (to: string, body: string, line: string, pictures?: Picture[]) => {
    const question = say(to, "question", body, line, { pictures });
    record({ type: "asked", messageId: question.id }, { waitingOn: question.id });
    if (to === "user") engine.refreshNeedsYou(start.cardId);
    else engine.enqueue({ kind: "answer", agentId: to, cardId: start.cardId, taskId: start.taskId, data: { messageId: question.id } });
    return `Your question has been sent. You'll carry on when the answer arrives. ${STOP}`;
  };

  const createTasks = (inputs: TaskInput[]): Task[] => {
    const existing = store.tasks(start.cardId);
    const byNumber = new Map(existing.filter((task) => task.status !== "cancelled").map((task) => [task.number, task]));
    const first = Math.max(0, ...existing.map((task) => task.number)) + 1;
    const last = first + inputs.length - 1;
    const now = Date.now();
    return inputs.map((input, i) => {
      const number = first + i;
      const dependsOn = [...new Set(input.dependsOn)].map((wanted) => {
        const dependency = byNumber.get(wanted);
        if (dependency) return dependency.id;
        throw new Error(
          wanted >= number && wanted <= last
            ? `Task ${number} ("${input.title}") can't depend on task ${wanted}, because it doesn't come before it. Put the tasks in the order they can be built.`
            : `Task ${number} ("${input.title}") depends on task ${wanted}, which doesn't exist. Your new tasks are numbered ${first} to ${last}, in the order you list them.`,
        );
      });
      const task: Task = {
        id: crypto.randomUUID(),
        companyId: start.companyId,
        cardId: start.cardId,
        number,
        title: input.title,
        description: input.description,
        acceptance: input.acceptance,
        assigneeId: developer(input.assignee).id,
        dependsOn,
        status: "todo",
        branch: null,
        qaFailures: 0,
        escalations: 0,
        summary: null,
        qaReport: null,
        createdAt: now,
        updatedAt: now,
      };
      byNumber.set(number, task);
      store.putTask(task);
      return task;
    });
  };

  const handOver = (tasks: Task[], line: string) => {
    tasks.forEach((task, i) =>
      say(task.assigneeId, "handoff", `**Task ${task.number}: ${task.title}**\n\n${task.description}`, i === 0 ? line : `Task ${task.number} is for you.`, { taskId: task.id }),
    );
  };

  const all: OfficeTool[] = [
    tool(
      "submit_requirements",
      "Stores the requirements and hands them on. Ends the job.",
      {
        requirements: text(60_000).describe("Markdown."),
        bug: z.boolean().default(false).describe("Whether the card reports something that is broken. QA makes it happen first."),
        ...(uiux && { mockup: z.boolean().default(false).describe("Whether the owner should see a mock-up first. Only for a new screen or a big change to a layout.") }),
        bubble,
      },
      inTx((input) => {
        const { bug } = input;
        const mockup = input.mockup === true;
        if (bug && mockup) throw new Error("A card can't have both bug and mockup. Choose one: a fix rarely needs a mock-up.");
        store.updateCard(start.cardId, { requirements: input.requirements });
        const next = bug ? qa : (mockup && uiux) || architect;
        say(next.id, "handoff", input.requirements, input.bubble);
        record({ type: "submitted", mockup, bug });
        return `The requirements are with ${next.name}. ${STOP}`;
      }),
    ),

    tool(
      "submit_mockup",
      "Shows the owner a mock-up and asks what they think. Ends your turn; you carry on when they answer, which can take days.",
      {
        text: text(20_000).describe("Markdown. What is shown, what you decided and why, and what the owner should decide."),
        pictures: z.array(pictureInput).min(1).max(6),
        bubble,
      },
      async (input) => {
        liveJob();
        const worktree = engine.cardPath(card());
        const pictures = await keepPictures(engine.home, worktree, await readPictures(worktree, input.pictures));
        return store.tx(() => {
          liveJob();
          return ask("user", input.text, input.bubble, pictures);
        });
      },
    ),

    tool(
      "finish_mockup",
      "Hands what the owner agreed to on to the Architect, with the pictures you last showed. Ends the job.",
      { agreed: text(20_000).describe("Markdown. What was agreed, with the owner's remarks worked in."), bubble },
      inTx((input) => {
        const asked = store.cardMessages(start.cardId).filter(({ from, to, kind }) => from === me.id && to === "user" && kind === "question");
        // Without a browser there are no pictures, and the owner's answer to a question has to do.
        if (!asked.at(-1)?.answeredAt) throw new Error("The owner hasn't agreed to anything yet. Show them a mock-up with submit_mockup first.");
        const pictures = asked.findLast((message) => message.pictures)?.pictures ?? [];
        store.updateCard(start.cardId, { mockup: { text: input.agreed, pictures } });
        say(architect.id, "handoff", input.agreed, input.bubble);
        record({ type: "submitted" });
        return `The mock-up is with the Architect. ${STOP}`;
      }),
    ),

    tool(
      "submit_reproduction",
      "Hands what you found out about the bug on to the Architect. Ends the job.",
      {
        reproduced: z.boolean().describe("Whether you made the bug happen."),
        report: text(40_000).describe("Markdown."),
        bubble,
      },
      inTx((input) => {
        const reproduction = `${input.reproduced ? REPRODUCED : "**Not reproduced.**"}\n\n${input.report}`;
        store.updateCard(start.cardId, { reproduction });
        say(architect.id, "report", reproduction, input.bubble);
        record({ type: "submitted" });
        return `Your report is with the Architect. ${STOP}`;
      }),
    ),

    tool(
      "submit_design",
      "Stores the design and gives the tasks to the developers. Ends the job.",
      {
        design: text(80_000).describe("Markdown. Developers and QA read it along with their task."),
        tasks: z.array(taskInput(assignee)).min(1).max(8).describe("In an order in which they can be built."),
        bubble,
      },
      inTx((input) => {
        const tasks = createTasks(input.tasks);
        store.updateCard(start.cardId, { design: input.design });
        handOver(tasks, input.bubble);
        record({ type: "submitted" });
        return `The design is stored with tasks ${tasks.map((task) => task.number).join(", ")}. ${STOP}`;
      }),
    ),

    tool(
      "sign_off",
      "Approves the combined result, or adds tasks for what still has to change. Ends the job.",
      {
        approved: z.boolean(),
        notes: text(20_000).describe("Markdown. What you checked, and what is missing if anything."),
        tasks: z.array(taskInput(assignee)).max(8).default([]).describe("Only when approved is false."),
        bubble,
      },
      inTx((input) => {
        if (input.approved && input.tasks.length) {
          throw new Error("You approved the work and added tasks. Either approve it without tasks, or set approved to false.");
        }
        if (!input.approved) {
          if (!input.tasks.length) throw new Error("Add at least one task that says what has to change, or set approved to true.");
          const rounds = store.get<number>(`rounds:${start.cardId}`) ?? 0;
          if (rounds >= MAX_SIGN_OFF_ROUNDS) {
            throw new Error(`You have added tasks at sign-off ${rounds} times on this card. Approve the work, or use ask_owner to explain what is still wrong and ask how to go on.`);
          }
          const tasks = createTasks(input.tasks);
          store.set(`rounds:${start.cardId}`, rounds + 1);
          handOver(tasks, input.bubble);
        }
        say(pm.id, "report", input.notes, input.bubble);
        record({ type: "submitted" });
        return input.approved ? `Signed off. ${STOP}` : `The new tasks are with the developers. ${STOP}`;
      }),
    ),

    tool(
      "revise_task",
      "Replaces the task's text and sends it back to a developer. Ends the job.",
      {
        title: text(200).optional().describe("Leave out to keep the current title."),
        description: text(20_000).describe("The whole new description."),
        acceptance: z.array(text(2000)).min(1).max(20).describe("All acceptance criteria."),
        assignee: assignee.optional().describe("Leave out to keep the current developer."),
        bubble,
      },
      inTx((input) => {
        const task = store.task(start.taskId!)!;
        const assigneeId = input.assignee ? developer(input.assignee).id : task.assigneeId;
        store.updateTask(task.id, {
          title: input.title ?? task.title,
          description: input.description,
          acceptance: input.acceptance,
          assigneeId,
          qaFailures: 0,
          reviewRounds: 0,
        });
        say(assigneeId, "handoff", input.description, input.bubble);
        record({ type: "submitted" });
        return `The task has been rewritten. ${STOP}`;
      }),
    ),

    tool(
      "submit_work",
      "Commits your working folder and hands the task in to be checked. Ends the job.",
      {
        summary: text(20_000).describe("Markdown. What changed, how you checked it, what whoever checks it should know."),
        pictures: z.array(pictureInput).max(4).default([]).describe("The result, if the task changes what people see."),
        bubble,
      },
      (input) =>
        engine.repo(start.companyId).lock(async () => {
          liveJob();
          const task = store.task(start.taskId!)!;
          const repo = engine.repo(start.companyId);
          const worktree = engine.taskPath(card(), task);
          const shown = await readPictures(worktree, input.pictures);
          const since =
            store.get<string>(`handed-in:${task.id}`) ?? (await repo.mergeBase(await repo.tip(card().branch!), await repo.tip(task.branch!)));
          const commit = await repo.commitAll(
            worktree,
            `${task.title}\n\nCard ${card().number}, task ${task.number}.`,
            `${me.name} (compAIny)`,
            { since },
          );
          const kept = await keepPictures(engine.home, worktree, shown);
          const pictures = kept.length ? kept : undefined;
          const needed = await needsReview(engine, task);
          return store.tx(() => {
            liveJob();
            store.set(`handed-in:${task.id}`, commit);
            store.updateTask(task.id, { summary: input.summary, pictures });
            const next = (needed && engine.hired(start.companyId, "reviewer")) || qa;
            say(next.id, "handoff", input.summary, input.bubble, { pictures });
            record({ type: "submitted" });
            return `Your work is committed and on its way to ${next.name}. ${STOP}`;
          });
        }),
    ),

    tool(
      "submit_review",
      "Records your review. Approving sends the task to QA; otherwise it goes back to the developer with your findings. Ends the job.",
      {
        approved: z.boolean(),
        findings: z.array(findingInput).max(30).default([]).describe("Only when approved is false. Everything that has to change."),
        notes: text(10_000).optional().describe("Markdown. Anything else worth knowing."),
        bubble,
      },
      inTx((input) => {
        if (input.approved && input.findings.length) throw new Error("You approved the work and listed findings. Either approve it without findings, or set approved to false.");
        if (!input.approved && !input.findings.length) throw new Error("Add at least one finding that says what has to change, or set approved to true.");
        const findings = input.findings.map(({ where, problem, instead }, i) => `### ${i + 1}. ${where}\n\n${problem}\n\n**Instead:** ${instead}`);
        const review = [input.approved ? "**Approved.**" : "**Sent back.**", ...findings, input.notes && `### Notes\n\n${input.notes}`].filter(Boolean).join("\n\n");
        const task = store.updateTask(start.taskId!, { review });
        say(task.assigneeId, "report", review, input.bubble);
        record({ type: "review", approved: input.approved });
        return `Your review is recorded. ${STOP}`;
      }),
    ),

    tool(
      "settle_review",
      "Decides what happens to the work after the Code Reviewer kept sending it back. Ends the job.",
      { changes: text(20_000).optional().describe("Markdown. What exactly the developer has to change. Leave out if the work can go to QA as it is."), bubble },
      inTx((input) => {
        const changes = input.changes ?? null;
        say(store.task(start.taskId!)!.assigneeId, "handoff", changes ?? "The work stays as it is and goes to QA.", input.bubble);
        record({ type: "settled", changes });
        return `Your decision is recorded. ${STOP}`;
      }),
    ),

    tool(
      "submit_security",
      "Records your verdict. Without blocking findings the card goes on; otherwise they become a task for the Senior Developer. Ends the job.",
      {
        blocking: z.array(holeInput).max(10).default([]).describe("Only what you can show an attack for, in what this card changes."),
        notes: text(20_000).describe("Markdown. What you checked, and lesser findings."),
        bubble,
      },
      inTx(({ blocking, notes, bubble: line }) => {
        const holes = blocking.map(({ title, where, attack, fix }, i) => `### ${i + 1}. ${title}\n\n**Where:** ${where}\n\n**Attack:** ${attack}\n\n**Fix:** ${fix}`).join("\n\n");
        if (blocking.length) {
          const rounds = store.get<number>(`security-rounds:${start.cardId}`) ?? 0;
          if (rounds >= MAX_SECURITY_ROUNDS) {
            throw new Error(`You have sent this card back ${rounds} times. Use ask_owner to explain what is still wrong and ask how to go on.`);
          }
          store.set(`security-rounds:${start.cardId}`, rounds + 1);
          engine.addServerTask(start.cardId, {
            title: "Close the security holes",
            description: `InfoSec found ways to misuse what this card changes. Close them at the cause, and look for the same mistake elsewhere in the card's changes.\n\n${holes}`,
            acceptance: [...blocking.map(({ title }) => `The attack in "${title}" no longer works`), "Everything else the card asks for still works"],
          });
        }
        const security = [blocking.length ? "**Has to be fixed.**" : "**Nothing blocking found.**", holes, `### Notes\n\n${notes}`].filter(Boolean).join("\n\n");
        store.updateCard(start.cardId, { security });
        say(pm.id, "report", security, line);
        record({ type: "submitted" });
        return `Your verdict is recorded. ${STOP}`;
      }),
    ),

    tool(
      "submit_qa",
      "Records the verdict. Passing merges the task; failing sends it back with your report. Ends the job.",
      { passed: z.boolean(), report: text(40_000).describe("Markdown."), bubble },
      inTx((input) => {
        const task = store.updateTask(start.taskId!, { qaReport: input.report });
        say(task.assigneeId, "report", input.report, input.bubble);
        record({ type: "qa", passed: input.passed });
        return `Your verdict is recorded. ${STOP}`;
      }),
    ),

    tool(
      "submit_report",
      "Commits your docs changes and gives the report to the owner. Ends the job.",
      { report: text(40_000).describe("Markdown, for the owner."), bubble },
      (input) =>
        engine.repo(start.companyId).lock(async () => {
          liveJob();
          await engine.repo(start.companyId).commitAll(
            engine.cardPath(card()),
            `Update docs for "${card().title}"\n\nCard ${card().number}.`,
            `${me.name} (compAIny)`,
            { since: "", allowEmpty: true },
          );
          return store.tx(() => {
            liveJob();
            store.updateCard(start.cardId, { report: input.report });
            say("user", "report", input.report, input.bubble);
            record({ type: "submitted" });
            return `The report is with the owner. ${STOP}`;
          });
        }),
    ),

    tool(
      "reply",
      "Sends your answer to whoever wrote to you. Ends the job.",
      { message: text(40_000).describe("Markdown."), bubble },
      inTx((input, job) => {
        const original = store.message(job.data.messageId!)!;
        const fields = { companyId: start.companyId, cardId: start.cardId, taskId: original.taskId, from: me.id, to: original.from, body: input.message, bubble: input.bubble };
        if (original.kind === "question") engine.answer(original, newMessage({ ...fields, kind: "answer" }));
        else store.putMessage(newMessage({ ...fields, kind: "answer", replyTo: original.id }));
        record({ type: "submitted" });
        return `Your answer has been sent. ${STOP}`;
      }),
    ),

    tool(
      "ask_owner",
      "Asks the owner a question, for decisions only they can make. Ends your turn; you carry on when they answer, which can take days.",
      { question: text(20_000).describe("Markdown. Give the options and what you recommend."), bubble },
      inTx((input) => ask("user", input.question, input.bubble)),
    ),

    tool(
      "ask_pm",
      "Asks the Project Manager about the requirements. Ends your turn; you carry on when the answer arrives.",
      { question: text(20_000).describe("Markdown."), bubble },
      inTx((input) => {
        const asked = store.cardMessages(start.cardId).filter((message) => message.kind === "question" && message.from === me.id && message.to === pm.id);
        if (asked.length >= MAX_QUESTIONS) {
          throw new Error(`You have asked the Project Manager ${MAX_QUESTIONS} questions on this card, which is the limit. Use ask_owner if you can't go on, or decide yourself and say so in your result.`);
        }
        return ask(pm.id, input.question, input.bubble);
      }),
    ),

    tool(
      "ask_architect",
      "Asks the Architect about your task. Ends your turn; you carry on when the answer arrives.",
      { question: text(20_000).describe("Markdown. Quote the code that matters; the Architect can't see your uncommitted files."), bubble },
      inTx((input) => {
        const asked = store.cardMessages(start.cardId).filter(
          (message) => message.kind === "question" && message.taskId === start.taskId && message.from !== architect.id && message.to === architect.id,
        );
        if (asked.length >= MAX_QUESTIONS) {
          throw new Error(`The Architect has answered ${MAX_QUESTIONS} questions on this task, which is the limit. Decide for yourself, do what fits the task best, and say what you decided in submit_work.`);
        }
        return ask(architect.id, input.question, input.bubble);
      }),
    ),
  ];
  return all.filter((candidate) => JOB_TOOLS[start.kind].includes(candidate.name));
}
