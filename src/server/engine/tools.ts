// The tools agents use to act on the company. A handler checks its input against
// the stored state, records the outcome on the job, and the engine takes it from
// there when the turn ends. Errors are written for the agent to act on.
import { z } from "zod";
import type { Message, Picture, Verdict } from "../../shared/types.ts";
import { keepPictures, MAX_MB, PICTURES_FOLDER, readPictures } from "../pictures.ts";
import type { OfficeTool } from "../runner/types.ts";
import type { Job, JobKind, JobResult } from "../store.ts";
import { type Engine, newMessage, type Run } from "./index.ts";
import { verdictText } from "./report.ts";
import { roundOf } from "./workflow.ts";

/** Nobody sees what an agent writes after its last tool call, so a summary there is wasted. */
export const STOP = "Stop here. Nothing you write now is read, so answer only \"Done\".";

export const text = (max: number) => z.string().trim().min(1).max(max);
export const bubble = text(300).describe("One short in-character line for the office, up to 100 characters.");

const pictureInput = z.object({
  file: text(200).describe(`The file's name in \`${PICTURES_FOLDER}\`, like "phone.png". At most ${MAX_MB} MB.`),
  caption: text(200).describe("What it shows, in a few words."),
});

const findingInput = z.object({
  what: text(4000).describe("What is wrong, and for whom."),
  where: text(500).describe("File and line, or the screen and the step."),
  how: text(4000).describe("How you know: what you ran and saw, or what you read in the code."),
  instead: text(4000).describe("What to do instead, concretely."),
});

const JOB_TOOLS: Record<JobKind, string[]> = {
  "pm.review": ["pass_on", "ask_owner"],
  "uiux.mockup": ["submit_mockup", "finish_mockup", "ask_owner"],
  "dev.work": ["submit_work", "ask_owner"],
  "dev.fix": ["submit_work", "ask_owner"],
  "reviewer.review": ["submit_review"],
  "qa.test": ["submit_review"],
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
  const uiux = engine.hired(start.companyId, "uiux");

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

  const ask = (body: string, line: string, pictures?: Picture[]) => {
    const question = say("user", "question", body, line, { pictures });
    record({ type: "asked", messageId: question.id }, { waitingOn: question.id });
    engine.refreshNeedsYou(start.cardId);
    return `Your question has been sent. You'll carry on when the answer arrives. ${STOP}`;
  };

  const all: OfficeTool[] = [
    tool(
      "pass_on",
      "Gives the card to whoever builds it, with the owner's words as they are. Ends the job.",
      {
        // Asked for by name, because a guess in a note reads like a fact to whoever builds the card.
        guessed: z.array(text(1000)).max(10).default([]).describe("Where you had to guess what the owner means: another careful reader of the same words, and of the names in their examples, would build something that people would tell apart from yours. Not a guess: how it's built, how much of it comes first, what happens to old data, and what simply stays as it is. Whoever builds it decides that and tells the owner. Empty if there is nothing."),
        note: text(10_000).optional().describe("Markdown. Only what you know that isn't on the card, such as something the owner told you."),
        ...(uiux && {
          builder: z.enum(["developer", "uiux"]).default("developer").describe("\"uiux\" if the card is mostly about what people see."),
          mockup: z.boolean().default(false).describe("Whether the owner should agree to a mock-up first. Only for a new screen or a big change to a layout."),
        }),
        after: z.array(z.number().int().positive()).max(10).default([]).describe("The numbers of open cards that have to be finished before anybody starts on this one. Usually empty."),
        bubble,
      },
      inTx((input) => {
        const isAnswered = store.cardMessages(start.cardId).some(({ from, kind, answeredAt }) => from === me.id && kind === "question" && answeredAt);
        if (input.guessed.length && !isAnswered) throw new Error("The owner can tell you, so don't guess. Ask them with ask_owner: say what you'd do, and what else they may mean.");
        const designer = engine.hired(start.companyId, "uiux");
        const builder = (input.builder === "uiux" && designer) || engine.nextDeveloper(start.companyId);
        const mockup = input.mockup === true;
        const waitsFor = input.after.map((number) => {
          const other = store.cards(start.companyId).find((one) => one.number === number);
          if (!other || other.id === start.cardId) throw new Error(`There is no other card ${number}.`);
          if (engine.waitsOn(other, start.cardId)) throw new Error(`Card ${number} waits for this one, so this one can't wait for it. Leave it out.`);
          return other.id;
        });
        store.updateCard(start.cardId, { requirements: input.note ?? null, waitsFor });
        engine.assign(start.cardId, builder, "todo");
        const next = (mockup && designer) || builder;
        say(next.id, "handoff", input.note ?? "This card is yours. It says all there is to know.", input.bubble);
        record({ type: "submitted", mockup });
        return `The card is with ${next.name}. ${STOP}`;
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
          return ask(input.text, input.bubble, pictures);
        });
      },
    ),

    tool(
      "finish_mockup",
      "Hands what the owner agreed to on to whoever builds it, with the pictures you last showed. Ends the job.",
      { agreed: text(20_000).describe("Markdown. What was agreed, with the owner's remarks worked in."), bubble },
      inTx((input) => {
        const asked = store.cardMessages(start.cardId).filter(({ from, to, kind }) => from === me.id && to === "user" && kind === "question");
        // Without a browser there are no pictures, and the owner's answer to a question has to do.
        if (!asked.at(-1)?.answeredAt) throw new Error("The owner hasn't agreed to anything yet. Show them a mock-up with submit_mockup first.");
        const pictures = asked.findLast((message) => message.pictures)?.pictures ?? [];
        store.updateCard(start.cardId, { mockup: { text: input.agreed, pictures } });
        const builder = engine.developerOf(card());
        say(builder.id, "handoff", input.agreed, input.bubble);
        record({ type: "submitted" });
        return `The mock-up is with ${builder.name}. ${STOP}`;
      }),
    ),

    tool(
      "submit_work",
      "Commits your working folder and hands the card in to be checked. Ends the job.",
      {
        summary: text(20_000).describe("Markdown, for the owner, who reads it before they approve the work: what they can do now, decisions you made for them, what behaves differently, how you checked it, and what you couldn't check. It replaces the one from your last hand-in."),
        pictures: z.array(pictureInput).max(4).default([]).describe("The result, if the card changes what people see. Leave it out to keep those from your last hand-in."),
        bubble,
      },
      (input) =>
        engine.repo(start.companyId).lock(async () => {
          liveJob();
          const repo = engine.repo(start.companyId);
          const worktree = engine.cardPath(card());
          const shown = await readPictures(worktree, input.pictures);
          // A fix may come down to a good reason to leave everything as it is.
          const since = start.kind === "dev.work" ? (await engine.changesOf(card())).base : undefined;
          await repo.commitAll(worktree, `${card().title}\n\nCard ${card().number}.`, `${me.name} (compAIny)`, { since });
          const kept = await keepPictures(engine.home, worktree, shown);
          return store.tx(() => {
            liveJob();
            const pictures = kept.length ? kept : undefined;
            store.updateTask(start.cardId, { summary: input.summary, ...(pictures && { pictures }) });
            const next = engine.hired(start.companyId, "reviewer") ?? engine.byRole(start.companyId, "qa");
            say(next.id, "handoff", input.summary, input.bubble, { pictures });
            record({ type: "submitted" });
            return `Your work is committed and on its way to be checked. ${STOP}`;
          });
        }),
    ),

    tool(
      "submit_review",
      "Records what you found. With findings the card goes back to the developer, who gets them as you write them. Without any it passes. Ends the job.",
      {
        findings: z.array(findingInput).max(30).describe("Everything that is wrong, however small. Empty if nothing is."),
        looked: text(10_000).describe("Markdown. What you ran and saw. Something wrong belongs in findings, not here."),
        unchecked: text(5000).optional().describe("Markdown. What you couldn't check, and why. Something wrong belongs in findings, not here."),
        bubble,
      },
      inTx(({ findings, looked, unchecked = null, bubble: line }, job) => {
        const { verdicts = [], assigneeId } = store.task(start.cardId)!;
        const { onlyMerge } = roundOf(engine, start.cardId);
        const verdict: Verdict = { agentId: me.id, role: me.role, round: job.data.round!, ...(onlyMerge && { onlyMerge }), findings, looked, unchecked, at: Date.now() };
        store.updateTask(start.cardId, { verdicts: [...verdicts, verdict] });
        say(assigneeId, "report", verdictText(verdict), line);
        record({ type: "submitted" });
        return `Your review is recorded. ${STOP}`;
      }),
    ),

    tool(
      "reply",
      "Sends your answer to whoever wrote to you. Ends the job.",
      { message: text(40_000).describe("Markdown."), bubble },
      inTx((input, job) => {
        const original = store.message(job.data.messageId!)!;
        store.putMessage(newMessage({ companyId: start.companyId, cardId: start.cardId, taskId: original.taskId, from: me.id, to: original.from, kind: "answer", replyTo: original.id, body: input.message, bubble: input.bubble }));
        record({ type: "submitted" });
        return `Your answer has been sent. ${STOP}`;
      }),
    ),

    tool(
      "ask_owner",
      "Asks the owner a question that only they can settle. Ends your turn; you carry on when they answer, which can take days.",
      { question: text(20_000).describe("Markdown. Give the options and what you recommend."), bubble },
      inTx((input) => ask(input.question, input.bubble)),
    ),
  ];
  return all.filter((candidate) => JOB_TOOLS[start.kind].includes(candidate.name));
}
