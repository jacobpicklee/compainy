// The tools agents use to act on the company. A handler checks its input against
// the stored state, records the outcome on the job, and the engine takes it from
// there when the turn ends. Errors are written for the agent to act on.
import { z } from "zod";
import type { Message, Task } from "../../shared/types.ts";
import type { OfficeTool } from "../runner/types.ts";
import type { Job, JobKind, JobResult } from "../store.ts";
import { type Engine, newMessage, type Run } from "./index.ts";

/** Questions between two colleagues on one task (or card) before they have to settle it. */
const MAX_QUESTIONS = 5;
/** Times the Architect may add tasks at sign-off before the owner is asked. */
const MAX_SIGN_OFF_ROUNDS = 2;

const text = (max: number) => z.string().trim().min(1).max(max);
const bubble = text(300).describe("One short in-character line for the office, up to 100 characters.");

const taskInput = z.object({
  title: text(200),
  description: text(20_000).describe("What to build, with everything the developer needs to know."),
  acceptance: z.array(text(2000)).min(1).max(20).describe("Criteria that QA can check, one per item."),
  assignee: z.enum(["senior", "junior"]),
  dependsOn: z
    .array(z.number().int().positive())
    .max(50)
    .default([])
    .describe("Numbers of the tasks that must be merged first."),
});
type TaskInput = z.infer<typeof taskInput>;

const JOB_TOOLS: Record<JobKind, string[]> = {
  "pm.review": ["submit_requirements", "ask_owner"],
  "pm.wrap_up": ["submit_report", "ask_owner"],
  "architect.design": ["submit_design", "ask_pm", "ask_owner"],
  "architect.sign_off": ["sign_off", "ask_pm", "ask_owner"],
  "architect.escalation": ["revise_task", "ask_pm", "ask_owner"],
  "dev.work": ["submit_work", "ask_architect"],
  "dev.fix": ["submit_work", "ask_architect"],
  "qa.test": ["submit_qa"],
  answer: ["reply", "ask_owner"],
};

export function toolsFor(engine: Engine, run: Run, start: Job): OfficeTool[] {
  const { store } = engine;
  const card = () => engine.card(start.cardId);
  const me = store.agent(start.agentId)!;
  const pm = engine.byRole(start.companyId, "pm");
  const architect = engine.byRole(start.companyId, "architect");
  const qa = engine.byRole(start.companyId, "qa");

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

  const say = (to: string, kind: Message["kind"], body: string, line: string, taskId = start.taskId) => {
    const message = newMessage({ companyId: start.companyId, cardId: start.cardId, taskId, from: me.id, to, kind, body, bubble: line });
    store.putMessage(message);
    return message;
  };

  function tool<S extends z.ZodRawShape>(
    name: string,
    description: string,
    input: S,
    handler: (input: z.infer<z.ZodObject<S>>) => string | Promise<string>,
  ): OfficeTool {
    const schema = z.object(input);
    return {
      name,
      description,
      input,
      handler: async (raw) => {
        run.lastSign = Date.now();
        const parsed = schema.safeParse(raw);
        if (!parsed.success) throw new Error(`${name} wasn't called correctly. ${z.prettifyError(parsed.error)}`);
        return handler(parsed.data);
      },
    } as OfficeTool;
  }

  /** For handlers with no git work: check and change in one transaction. */
  const inTx =
    <I>(handler: (input: I, job: Job) => string) =>
    (input: I) =>
      store.tx(() => handler(input, liveJob()));

  const ask = (to: string, body: string, line: string) => {
    const question = say(to, "question", body, line);
    record({ type: "asked", messageId: question.id }, { waitingOn: question.id });
    if (to === "user") engine.refreshNeedsYou(start.cardId);
    else engine.enqueue({ kind: "answer", agentId: to, cardId: start.cardId, taskId: start.taskId, data: { messageId: question.id } });
    return "Your question has been sent. End your turn now; you'll carry on when the answer arrives.";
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
      const assignee = engine.byRole(start.companyId, input.assignee === "senior" ? "senior_dev" : "junior_dev");
      const task: Task = {
        id: crypto.randomUUID(),
        companyId: start.companyId,
        cardId: start.cardId,
        number,
        title: input.title,
        description: input.description,
        acceptance: input.acceptance,
        assigneeId: assignee.id,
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
      say(task.assigneeId, "handoff", `**Task ${task.number}: ${task.title}**\n\n${task.description}`, i === 0 ? line : `Task ${task.number} is yours too.`, task.id),
    );
  };

  const all: OfficeTool[] = [
    tool(
      "submit_requirements",
      "Hands the requirements to the Architect. Ends the job.",
      { requirements: text(60_000).describe("Markdown."), bubble },
      inTx((input) => {
        store.updateCard(start.cardId, { requirements: input.requirements });
        say(architect.id, "handoff", input.requirements, input.bubble);
        record({ type: "submitted" });
        return "The requirements are with the Architect. End your turn now.";
      }),
    ),

    tool(
      "submit_design",
      "Stores the design and gives the tasks to the developers. Ends the job.",
      {
        design: text(80_000).describe("Markdown. Developers and QA read it along with their task."),
        tasks: z.array(taskInput).min(1).max(8).describe("In an order in which they can be built."),
        bubble,
      },
      inTx((input) => {
        const tasks = createTasks(input.tasks);
        store.updateCard(start.cardId, { design: input.design });
        handOver(tasks, input.bubble);
        record({ type: "submitted" });
        return `The design is stored with tasks ${tasks.map((task) => task.number).join(", ")}. End your turn now.`;
      }),
    ),

    tool(
      "sign_off",
      "Approves the combined result, or adds tasks for what still has to change. Ends the job.",
      {
        approved: z.boolean(),
        notes: text(20_000).describe("Markdown. What you checked, and what is missing if anything."),
        tasks: z.array(taskInput).max(8).default([]).describe("Only when approved is false."),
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
        return input.approved ? "Signed off. End your turn now." : "The new tasks are with the developers. End your turn now.";
      }),
    ),

    tool(
      "revise_task",
      "Replaces the task's text and sends it back to a developer. Ends the job.",
      {
        title: text(200).optional().describe("Leave out to keep the current title."),
        description: text(20_000).describe("The whole new description."),
        acceptance: z.array(text(2000)).min(1).max(20).describe("All acceptance criteria."),
        assignee: z.enum(["senior", "junior"]).optional().describe("Leave out to keep the current developer."),
        bubble,
      },
      inTx((input) => {
        const task = store.task(start.taskId!)!;
        const assigneeId = input.assignee
          ? engine.byRole(start.companyId, input.assignee === "senior" ? "senior_dev" : "junior_dev").id
          : task.assigneeId;
        store.updateTask(task.id, {
          title: input.title ?? task.title,
          description: input.description,
          acceptance: input.acceptance,
          assigneeId,
          qaFailures: 0,
        });
        say(assigneeId, "handoff", input.description, input.bubble);
        record({ type: "submitted" });
        return "The task has been rewritten. End your turn now.";
      }),
    ),

    tool(
      "submit_work",
      "Commits your working folder and sends the task to QA. Ends the job.",
      { summary: text(20_000).describe("Markdown. What changed, how you checked it, what QA should know."), bubble },
      (input) =>
        engine.repo(start.companyId).lock(async () => {
          liveJob();
          const task = store.task(start.taskId!)!;
          const repo = engine.repo(start.companyId);
          const since =
            store.get<string>(`handed-in:${task.id}`) ?? (await repo.mergeBase(await repo.tip(card().branch!), await repo.tip(task.branch!)));
          const commit = await repo.commitAll(
            engine.taskPath(card(), task),
            `${task.title}\n\nCard ${card().number}, task ${task.number}.`,
            `${me.name} (compAIny)`,
            { since },
          );
          return store.tx(() => {
            liveJob();
            store.set(`handed-in:${task.id}`, commit);
            store.updateTask(task.id, { summary: input.summary });
            say(qa.id, "handoff", input.summary, input.bubble);
            record({ type: "submitted" });
            return "Your work is committed and on its way to QA. End your turn now.";
          });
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
        return "Your verdict is recorded. End your turn now.";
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
            return "The report is with the owner. End your turn now.";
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
        return "Your answer has been sent. End your turn now.";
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
