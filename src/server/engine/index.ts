// The engine decides whose turn it is. It is a state machine over the store:
// a job's tool call records a result, and when the turn ends the result moves the
// work on. Anything in memory here can be lost at any moment without harm.
import { existsSync } from "node:fs";
import { lstat, readFile, realpath } from "node:fs/promises";
import { join, sep } from "node:path";
import type {
  Agent,
  Card,
  CardDiff,
  Company,
  CompanySnapshot,
  CompanySummary,
  CreateCardRequest,
  CreateCompanyRequest,
  DecorateRequest,
  EngineStatus,
  Idea,
  Message,
  NeedsYou,
  SendMessageRequest,
  Settings,
  StaffRequest,
  Task,
  UpdateAgentRequest,
  UpdateCompanyRequest,
} from "../../shared/types.ts";
import { DESIGNER } from "../../shared/types.ts";
import { messageOf, Refusal } from "../errors.ts";
import { checkBaseBranch, hasFiles, openRepo, Repo } from "../git.ts";
import { layOutPictures } from "../pictures.ts";
import type { Access, AgentRunner, CommandResult, RunRequest, RunResult, UsageLimit } from "../runner/types.ts";
import type { Job, Store } from "../store.ts";
import { ASIDE_FOLDERS } from "./aside.ts";
import { chatDue, say, startChat } from "./chat.ts";
import { checkProblem, dropCheck, passedCheck, retryCheck, startChecks } from "./check.ts";
import { coachDue, dismissCoach, startCoach } from "./coach.ts";
import { scanDependencies } from "./dependencies.ts";
import { deploy, deployDue, deployFailed, deployProblem, retryDeploy, settleDeploy } from "./deploy.ts";
import { askDesigner, designerDue, recoverDesigner, startDesigner } from "./designer.ts";
import { folderHold, needsFolders } from "./folders.ts";
import { dismissJanitor, giveWay, janitorDue, startCleaning } from "./janitor.ts";
import { DEFAULT_COMPANY_SETTINGS, DEFAULT_SETTINGS, GRACE_MS, JOB_LIMITS, LOOK_AGAIN_MS, RETRY_DELAY_MS, SILENCE_MS, UNKNOWN_RESET_MS } from "./limits.ts";
import { dismissMuse, museDue, startMuse } from "./muse.ts";
import { cap, followUpPrompt, fullPrompt, type PromptContext, systemPrompt } from "./prompts.ts";
import { checkPaths } from "./settings.ts";
import { newAgent, newTeam } from "./team.ts";
import { toolsFor } from "./tools.ts";
import { finishJob } from "./workflow.ts";

const MINUTE = 60_000;

/** Its branch is part of the default branch now. */
const isMerged = (card: Card) => card.column === "deploying" || card.column === "done";

/** What a card that waits for approval says when there is nothing special about it. */
export const WORK_IS_FINISHED = "The work is finished. Approve it, or ask for changes.";

/** What the card says about a hold on the whole company, such as a used-up budget. Anybody else who is stuck has sent a message. */
const shownHold = ({ needsYou }: Card) => (needsYou?.reason === "stuck" && needsYou.messageId === null ? needsYou.text : null);

/** Who has a turn without a card, once a day or a week. */
const ERRANDS = [{ due: museDue, start: startMuse }, { due: coachDue, start: startCoach }];

interface Limit extends UsageLimit {
  at: number;
}

/** One job being worked on in this process. */
export interface Run {
  jobId: string;
  agentId: string;
  cardId: string;
  /** Null when only the last step of a job is being finished, with no agent involved. */
  turnId: string | null;
  /** Takes no place among the turns that may run at once. */
  beside?: boolean;
  cwd: string | null;
  abort: AbortController;
  lastSign: number;
  done: Promise<void>;
}

export interface EngineOptions {
  store: Store;
  runner: AgentRunner;
  /** Real path of the data folder. */
  home: string;
  fake?: boolean;
  // For the tests. See limits.ts.
  retryDelayMs?: number;
  graceMs?: number;
  silenceMs?: number;
  lookAgainMs?: number;
  /** Send a designer to new companies. Default true. */
  decorateNew?: boolean;
  /** What time it is for things that happen once a day. */
  now?: () => number;
}

/** What differs from turn to turn. The rest comes from the settings. */
export type TurnRequest = Pick<RunRequest, "role" | "model" | "effort" | "systemPrompt" | "prompt" | "cwd" | "resumeSessionId" | "tools" | "onSession" | "onActivity">;

/** How a turn went that never got going. */
export const failedTurn = (error: unknown): RunResult => ({
  outcome: "error",
  error: messageOf(error),
  sessionId: null,
  finalText: null,
  usage: { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, estimatedUsd: 0 },
});

export const newMessage = (
  fields: Pick<Message, "companyId" | "cardId" | "from" | "to" | "kind" | "body"> & Partial<Message>,
): Message => ({
  id: crypto.randomUUID(),
  taskId: null,
  bubble: null,
  replyTo: null,
  answeredAt: null,
  createdAt: Date.now(),
  ...fields,
});

export class Engine {
  readonly store: Store;
  readonly running = new Map<string, Run>();
  /** Deploys going on, by company. */
  private deploys = new Map<string, { abort: AbortController; done: Promise<void> }>();
  private runner: AgentRunner;
  readonly home: string;
  private fake: boolean;
  readonly retryDelayMs: number;
  readonly graceMs: number;
  private silenceMs: number;
  private lookAgainMs: number;
  private decorateNew: boolean;
  readonly now: () => number;

  private repos = new Map<string, Repo>();
  private background = new Set<Promise<void>>();
  private cleanupSkipped = new Set<string>();
  private statusListeners = new Set<(status: EngineStatus) => void>();
  private lastStatus = "";
  private started = false;
  private stopped = false;
  private poked = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private watchdog: ReturnType<typeof setInterval> | null = null;

  constructor(options: EngineOptions) {
    this.store = options.store;
    this.runner = options.runner;
    this.home = options.home;
    this.fake = options.fake ?? false;
    this.retryDelayMs = options.retryDelayMs ?? RETRY_DELAY_MS;
    this.graceMs = options.graceMs ?? GRACE_MS;
    this.silenceMs = options.silenceMs ?? SILENCE_MS;
    this.lookAgainMs = options.lookAgainMs ?? LOOK_AGAIN_MS;
    this.decorateNew = options.decorateNew ?? true;
    this.now = options.now ?? Date.now;
  }

  // ---- Starting and stopping

  /** Picks up where the last process stopped. */
  async start() {
    const { store } = this;
    store.tx(() => {
      for (const turn of store.openTurns()) {
        store.putTurn({ ...turn, endedAt: Date.now(), outcome: "aborted", error: "The server stopped during this turn." });
      }
      for (const job of store.jobs("running")) {
        // The session may or may not have received its last prompt, so it gets the whole job again.
        store.updateJob(job.id, { state: "queued", promptedSession: null });
      }
      for (const company of store.companies()) for (const agent of store.agents(company.id)) this.rest(agent.id);
    });
    for (const company of store.companies()) {
      await this.clearUp(company);
      recoverDesigner(this, company);
    }
    this.started = true;
    store.onCommit((events) => {
      if (events.length) this.poke();
    });
    this.watchdog = setInterval(() => this.checkSilence(), Math.min(this.silenceMs, MINUTE));
    this.poke();
  }

  /** What the last process had no time to put away. */
  private async clearUp(company: Company) {
    try {
      const repo = this.repo(company.id);
      for (const path of this.store.keys("ready:")) {
        if (path.startsWith(repo.worktreeRoot + sep)) await repo.clearStaleLocks(path);
      }
      for (const { branch } of [...this.store.cards(company.id), ...this.store.companyTasks(company.id)]) {
        if (branch) await repo.clearStaleBranchLock(branch);
      }
      for (const name of ASIDE_FOLDERS) await repo.removeWorktree(join(repo.worktreeRoot, name));
      this.inBackground(repo.emptyTrash());
    } catch (error) {
      console.warn(`Couldn't check ${company.repoPath}:`, messageOf(error));
    }
  }

  /** Stops turns without deciding anything about them. The next start carries on. */
  async stop() {
    this.stopped = true;
    if (this.timer) clearTimeout(this.timer);
    if (this.watchdog) clearInterval(this.watchdog);
    const runs = [...this.running.values()];
    for (const run of [...runs, ...this.deploys.values()]) run.abort.abort();
    await Promise.race([
      Promise.all([...[...runs, ...this.deploys.values()].map((run) => run.done), ...this.background]),
      Bun.sleep(10_000),
    ]);
  }

  inBackground(work: Promise<void>) {
    const tracked = work.catch((error) => console.warn("Tidying up failed:", messageOf(error)));
    this.background.add(tracked);
    void tracked.finally(() => this.background.delete(tracked));
  }

  get isStopped() {
    return this.stopped;
  }

  // ---- Reading

  companies(): CompanySummary[] {
    return this.store.companies().map((company) => {
      const cards = this.store.cards(company.id);
      return {
        company,
        agents: this.store.agents(company.id),
        openCards: cards.filter((card) => card.column !== "done" && card.column !== "cancelled").length,
        needsYou: cards.filter((card) => card.needsYou).length,
        todayUsd: this.todayUsd(company.id),
      };
    });
  }

  snapshot(companyId: string): CompanySnapshot {
    const { store } = this;
    return {
      company: this.company(companyId),
      agents: store.agents(companyId),
      cards: store.cards(companyId),
      tasks: store.companyTasks(companyId),
      ideas: store.ideas(companyId),
      messages: store.recentMessages(companyId, 500),
      turns: store.recentTurns(companyId, 200),
      todayUsd: this.todayUsd(companyId),
      lastSeq: store.lastSeq(),
    };
  }

  company(id: string): Company {
    const company = this.store.company(id);
    if (!company) throw new Refusal("That company doesn't exist.", 404);
    return company;
  }

  card(id: string): Card {
    const card = this.store.card(id);
    if (!card) throw new Refusal("That card doesn't exist.", 404);
    return card;
  }

  /** An idea that isn't on the board yet. */
  private idea(id: string): Idea {
    const idea = this.store.idea(id);
    if (!idea) throw new Refusal("That idea doesn't exist.", 404);
    const card = idea.cardId && this.card(idea.cardId);
    if (card) throw new Refusal(`Idea ${idea.number} is on the board already, as card ${card.number}.`);
    return idea;
  }

  async diff(cardId: string): Promise<CardDiff> {
    const card = this.card(cardId);
    const repo = this.repo(card.companyId);
    const merged = this.store.get<{ base: string; head: string }>(`merged:${cardId}`);
    if (isMerged(card) && merged) return repo.diff(merged.base, merged.head, 1_000_000);
    if (!card.branch || !(await repo.branchExists(card.branch))) return { patch: "", truncated: false };
    const { base, head } = await this.changesOf(card, null);
    return repo.diff(base, head, 1_000_000);
  }

  // ---- What the owner can do

  async createCompany(input: CreateCompanyRequest): Promise<Company> {
    const { path, defaultBranch } = await openRepo(input.repoPath, input.createRepo ?? false, this.home, input.defaultBranch);
    const decorate = this.decorateNew && (await hasFiles(path, defaultBranch));
    return this.store.tx(() => {
      const other = this.store.companies().find((company) => company.repoPath === path);
      if (other) throw new Refusal(`${other.name} already works on ${path}.`);
      const company: Company = {
        id: crypto.randomUUID(),
        name: input.name,
        repoPath: path,
        defaultBranch,
        paused: false,
        settings: DEFAULT_COMPANY_SETTINGS,
        createdAt: Date.now(),
      };
      this.store.putCompany(company);
      for (const agent of newTeam(company.id)) this.store.putAgent(agent);
      return decorate ? askDesigner(this, company.id, null, true) : company;
    });
  }

  async updateCompany(id: string, patch: UpdateCompanyRequest): Promise<Company> {
    const { repoPath } = this.company(id);
    if (patch.defaultBranch !== undefined) await checkBaseBranch(repoPath, patch.defaultBranch);
    const settings = await checkPaths(patch.settings ?? {}, repoPath, this.home);
    return this.store.tx(() => {
      const company = this.company(id);
      if (patch.defaultBranch !== undefined && patch.defaultBranch !== company.defaultBranch) {
        const busy = this.store.cards(id).filter((card) => !["inbox", "done", "cancelled"].includes(card.column));
        if (busy.length) {
          throw new Refusal(
            `The branch can only be changed while no card is in progress. Finish or cancel ${busy.map((card) => `card ${card.number}`).join(", ")} first.`,
          );
        }
      }
      const next = { ...company, ...patch, settings: { ...company.settings, ...settings } };
      if (next.settings.autoMerge && next.settings.deployCommand) {
        throw new Refusal("A company with a deploy command can't merge without asking you, because deploying needs your approval. Turn one of them off.", 400);
      }
      // The owner has settled how it looks, so an old failure is no news any more.
      if (patch.theme !== undefined && next.decorating?.state === "failed") next.decorating = null;
      this.store.putCompany(next);
      return next;
    });
  }

  decorate(companyId: string, { wish }: DecorateRequest): Company {
    return askDesigner(this, companyId, wish || null);
  }

  updateAgent(id: string, patch: UpdateAgentRequest): Agent {
    return this.store.tx(() => {
      const agent = this.store.agent(id);
      if (!agent) throw new Refusal("That agent doesn't exist.", 404);
      const next = { ...agent, ...patch };
      this.store.putAgent(next);
      return next;
    });
  }

  /**
   * Hires somebody for an optional role, or lets them go. A job they haven't finished is
   * stopped, and the card goes on without it. That step is a job's last one, so it waits
   * until their turn is really over, and a restart in between does no harm.
   */
  staff(companyId: string, { role, hired }: StaffRequest): Agent {
    const { store } = this;
    return store.tx(() => {
      this.company(companyId);
      const team = store.agents(companyId);
      const known = team.find((member) => member.role === role);
      if (!known && !hired) throw new Refusal("Nobody has that job here.", 404);
      if (known && !known.away === hired) return known;
      if (known && !hired) this.refuseUnfinishedWork(known);
      const agent = { ...(known ?? newAgent(companyId, role, team)), away: !hired };
      store.putAgent(agent);
      if (hired) return agent;
      for (const state of ["queued", "running", "waiting", "failed"] as const) {
        for (const job of store.jobs(state)) {
          if (job.agentId !== agent.id) continue;
          store.updateJob(job.id, { state: "queued", result: { type: "skipped" }, waitingOn: null });
          this.running.get(job.id)?.abort.abort();
          this.refreshNeedsYou(job.cardId);
        }
      }
      if (role === "muse") dismissMuse(this, agent);
      if (role === "janitor") dismissJanitor(this, agent);
      if (role === "coach") dismissCoach(this, agent);
      if (!this.isBusy(agent.id)) this.rest(agent.id);
      return store.agent(agent.id)!;
    });
  }

  /** Checks can be skipped, but what somebody is building has to be finished by them. */
  private refuseUnfinishedWork(agent: Agent) {
    const unfinished = this.store.companyTasks(agent.companyId).filter(({ assigneeId, status }) => assigneeId === agent.id && status !== "merged" && status !== "cancelled");
    if (!unfinished.length) return;
    const cards = [...new Set(unfinished.map(({ cardId }) => cardId))].map((id) => this.card(id)).map(({ number, title }) => `card ${number} ("${title}")`);
    throw new Refusal(`${agent.name} is still building ${cards.join(" and ")}. Let them go once that is finished, or cancel it first.`);
  }

  createCard(companyId: string, input: CreateCardRequest): Card {
    return this.store.tx(() => {
      this.company(companyId);
      const now = Date.now();
      const card: Card = {
        id: crypto.randomUUID(),
        companyId,
        number: Math.max(0, ...this.store.cards(companyId).map((other) => other.number)) + 1,
        title: input.title,
        body: input.body,
        column: "inbox",
        needsYou: null,
        requirements: null,
        design: null,
        report: null,
        branch: null,
        createdAt: now,
        updatedAt: now,
      };
      this.store.putCard(card);
      return card;
    });
  }

  /** Puts an idea on the board, also one that the owner had passed on. */
  makeCard(ideaId: string, changes: Partial<CreateCardRequest> = {}): Card {
    return this.store.tx(() => {
      const idea = this.idea(ideaId);
      const card = this.createCard(idea.companyId, { title: changes.title ?? idea.title, body: changes.body ?? idea.body });
      this.store.putIdea({ ...idea, status: "card", reason: null, cardId: card.id, updatedAt: Date.now() });
      return card;
    });
  }

  passOnIdea(ideaId: string, reason?: string): Idea {
    return this.store.tx(() => {
      const idea = this.idea(ideaId);
      if (idea.status === "passed") throw new Refusal(`Idea ${idea.number} was passed on already.`);
      const next: Idea = { ...idea, status: "passed", reason: reason || null, updatedAt: Date.now() };
      this.store.putIdea(next);
      return next;
    });
  }

  sendMessage(cardId: string, input: SendMessageRequest): Message {
    return this.store.tx(() => {
      const card = this.card(cardId);
      const fields = { companyId: card.companyId, cardId, from: "user", body: input.body };

      // The website may not know who asked, so the question decides who gets the answer.
      if (input.replyTo) {
        const question = this.store.message(input.replyTo);
        if (!question || question.cardId !== cardId || question.kind !== "question" || question.to !== "user") {
          throw new Refusal("That question doesn't exist on this card.", 404);
        }
        if (question.answeredAt) throw new Refusal("That question has already been answered.");
        if (!this.asker(question)) throw new Refusal("Nobody is waiting for that answer any more.");
        return this.answer(question, newMessage({ ...fields, to: question.from, taskId: question.taskId, kind: "answer" }));
      }

      const agent = this.store.agent(input.to);
      if (!agent || agent.companyId !== card.companyId) throw new Refusal("That agent doesn't work here.", 404);

      if (agent.role !== "pm" && agent.role !== "architect") {
        throw new Refusal("You can write to the Project Manager or the Architect. They pass things on.", 400);
      }
      // The PM can do something about it, whatever it is.
      if (agent.role === "pm") return say(this, agent, cardId, input.body);
      const message = newMessage({ ...fields, to: agent.id, kind: "chat" });
      this.store.putMessage(message);
      this.enqueue({ kind: "answer", agentId: agent.id, cardId, data: { messageId: message.id } });
      return message;
    });
  }

  /** Says something to the PM, or to Muse, that isn't about a card. */
  tell(companyId: string, body: string, to?: string): Message {
    this.company(companyId);
    const agent = this.talkers(companyId).find(({ id, role }) => (to ? id === to : role === "pm"));
    if (!agent) {
      const isMuse = this.store.agent(to!)?.role === "muse";
      throw new Refusal(isMuse ? "Nobody has the job of Muse here any more. You can hire them again on the website." : "You can write to the Project Manager or to Muse. They pass things on.", 400);
    }
    return say(this, agent, null, body);
  }

  /** Who talks with the owner about anything. */
  private talkers(companyId: string): Agent[] {
    return this.store.agents(companyId).filter(({ role, away }) => role === "pm" || (role === "muse" && !away));
  }

  /** Why nobody can answer the owner now, or null. */
  silence(companyId: string): string | null {
    const company = this.company(companyId);
    const pause = this.usagePause();
    if (pause) return pause.reason;
    return this.isOverBudget(company) ? `Today's budget of $${company.settings.dailyBudgetUsd} is used up.` : null;
  }

  async approve(cardId: string): Promise<Card> {
    const { companyId } = this.card(cardId);
    return this.repo(companyId).lock(async () => {
      if (this.card(cardId).column !== "approval") throw new Refusal("This card isn't waiting for approval.");
      // The command builds from the folder that this would change.
      if (this.isDeploying(companyId)) throw new Refusal("Another card is being deployed right now. Approve this one once it's live. Nothing was merged.");
      await this.mergeCard(cardId);
      return this.card(cardId);
    });
  }

  /**
   * Merges a finished card into the default branch, inside the repository lock.
   * If the default branch has moved in a way that conflicts, a developer gets a
   * task to sort it out. Throws when the owner's checkout is in the way.
   */
  async mergeCard(cardId: string, alsoInTx: () => void = () => {}): Promise<void> {
    const { store } = this;
    const card = this.card(cardId);
    const company = this.company(card.companyId);
    const repo = this.repo(company.id);
    const head = await repo.tip(card.branch!);
    const base = await repo.mergeBase(await repo.tip(company.defaultBranch), head);
    // After a crash between the merge and the update below, base is already head. Keep the first record then.
    if (base !== head) store.set(`merged:${cardId}`, { base, head });
    const result = await repo.merge(
      company.defaultBranch,
      card.branch!,
      `${card.title}\n\nCard ${card.number}, built by ${company.name} with compAIny.`,
    );
    store.tx(() => {
      alsoInTx();
      if (result.status !== "conflict") {
        store.updateCard(cardId, { column: company.settings.deployCommand ? "deploying" : "done" });
        store.set(`note:${cardId}`, null);
        store.set(`cleanup:${cardId}`, true);
        this.log(card, `Card ${card.number} was merged into ${company.defaultBranch}.`);
      } else {
        store.set(`merged:${cardId}`, null);
        store.set(`conflicts:${cardId}`, (store.get<number>(`conflicts:${cardId}`) ?? 0) + 1);
        this.createConflictTask(card, company, result.files);
      }
      this.refreshNeedsYou(cardId);
    });
  }

  private createConflictTask(card: Card, company: Company, files: string[]) {
    const task = this.addServerTask(card.id, {
      title: `Bring in the latest ${company.defaultBranch}`,
      description: `${company.defaultBranch} has changed since this card started, and the changes conflict in ${files.join(", ")}. Merge them so that both sides keep working.`,
      acceptance: [
        "The card's requirements are still met",
        `What changed on ${company.defaultBranch} still works`,
        "No conflict markers are left",
      ],
    });
    // Whatever InfoSec said was about the work without this.
    this.store.updateCard(card.id, { column: "in_progress", security: null });
    this.enqueue({ kind: "dev.work", agentId: task.assigneeId, cardId: card.id, taskId: task.id, data: { mergeFrom: "default" } });
  }

  /** A task that the Architect had no part in, for the Senior Developer. Call inside a transaction. */
  addServerTask(cardId: string, fields: Pick<Task, "title" | "description" | "acceptance">): Task {
    const { companyId } = this.card(cardId);
    const now = Date.now();
    const task: Task = {
      ...fields,
      id: crypto.randomUUID(),
      companyId,
      cardId,
      number: Math.max(0, ...this.store.tasks(cardId).map((other) => other.number)) + 1,
      assigneeId: this.byRole(companyId, "senior_dev").id,
      dependsOn: [],
      status: "todo",
      branch: null,
      qaFailures: 0,
      escalations: 0,
      summary: null,
      qaReport: null,
      createdAt: now,
      updatedAt: now,
    };
    this.store.putTask(task);
    this.store.putMessage(
      newMessage({ companyId, cardId, taskId: task.id, from: "system", to: task.assigneeId, kind: "handoff", body: task.description }),
    );
    return task;
  }

  requestChanges(cardId: string, body: string): Card {
    const { store } = this;
    return store.tx(() => {
      const card = this.card(cardId);
      if (card.column !== "approval") throw new Refusal("You can request changes once the card is waiting for approval.");
      const architect = this.byRole(card.companyId, "architect");
      store.putMessage(
        newMessage({ companyId: card.companyId, cardId, from: "user", to: architect.id, kind: "handoff", body }),
      );
      store.set(`note:${cardId}`, null);
      store.set(`rounds:${cardId}`, null);
      store.set(`security-rounds:${cardId}`, null);
      store.set(`conflicts:${cardId}`, null);
      store.updateCard(cardId, { column: "design" });
      this.enqueue({ kind: "architect.design", agentId: architect.id, cardId, data: { changes: body } });
      return this.refreshNeedsYou(cardId);
    });
  }

  retry(cardId: string): Card {
    return this.store.tx(() => {
      const card = this.card(cardId);
      if (shownHold(card)) {
        // Only the settings or the folder itself can end it. This just looks again.
        this.poke();
        const company = this.company(card.companyId);
        return this.refreshNeedsYou(cardId, (this.budgetHold(company) ?? folderHold(this, company))?.text ?? null);
      }
      const failed = this.store.cardJobs(cardId).filter((job) => job.state === "failed");
      const deploys = deployProblem(this, cardId) !== null;
      if (deploys) retryDeploy(this, cardId);
      const checks = checkProblem(this, cardId) !== null;
      if (checks) retryCheck(this, cardId);
      if (!failed.length && !deploys && !checks) throw new Refusal("Nothing on this card has failed.");
      for (const job of failed) {
        this.store.updateJob(job.id, {
          state: "queued",
          reminders: 0,
          continues: 0,
          errors: 0,
          notBefore: 0,
          error: null,
          // An answer that hasn't been delivered yet is worth more than a note about the failure.
          nudge: job.nudge?.type === "answer" ? job.nudge : { type: "continue", why: `The owner asked you to try again. What went wrong: ${job.error}` },
        });
      }
      return this.refreshNeedsYou(cardId);
    });
  }

  async cancel(cardId: string): Promise<Card> {
    const { store } = this;
    const { companyId, column } = this.card(cardId);
    const stopRuns = () => {
      for (const run of this.running.values()) if (run.cardId === cardId) run.abort.abort();
    };
    // Cloning a large folder is the one slow step that would keep the owner waiting below.
    if (!["deploying", "done", "cancelled"].includes(column)) stopRuns();
    // Waits for a git step in progress, so a card is never both merged and cancelled.
    return this.repo(companyId).lock(async () => {
      const card = store.tx(() => {
        const { column } = this.card(cardId);
        if (column === "done") throw new Refusal("This card is already done.");
        if (column === "deploying") throw new Refusal("This card is merged already, so it can't be cancelled any more.");
        if (column === "cancelled") throw new Refusal("This card is already cancelled.");
        for (const job of store.cardJobs(cardId)) {
          if (job.state !== "done" && job.state !== "cancelled") store.updateJob(job.id, { state: "cancelled" });
        }
        for (const task of store.tasks(cardId)) {
          if (task.status !== "merged") store.updateTask(task.id, { status: "cancelled" });
        }
        dropCheck(this, cardId);
        store.updateCard(cardId, { column: "cancelled" });
        store.set(`cleanup:${cardId}`, true);
        for (const agent of store.agents(companyId)) if (!this.isBusy(agent.id)) this.rest(agent.id);
        return this.refreshNeedsYou(cardId);
      });
      stopRuns();
      return card;
    });
  }

  // ---- Settings, usage and status

  settings(): Settings {
    return { ...DEFAULT_SETTINGS, ...this.store.get<Partial<Settings>>("settings") };
  }

  updateSettings(patch: Partial<Settings>): EngineStatus {
    this.store.set("settings", { ...this.settings(), ...patch });
    this.poke();
    return this.status();
  }

  private limits(): Record<string, Limit> {
    const now = Date.now();
    const limits = this.store.get<Record<string, Limit>>("limits") ?? {};
    return Object.fromEntries(Object.entries(limits).filter(([, limit]) => limit.resetsAt === null || limit.resetsAt > now));
  }

  private noteLimit(limit: UsageLimit) {
    if (this.stopped) return;
    const limits = this.limits();
    // A limit that hasn't reset is still the same window, so what was known about it stays known.
    const known = limits[limit.type];
    const merged: Limit = {
      ...limit,
      utilization: limit.utilization ?? known?.utilization ?? null,
      resetsAt: limit.resetsAt ?? known?.resetsAt ?? null,
      at: Date.now(),
    };
    this.store.set("limits", { ...limits, [limit.type]: merged });
    this.poke();
  }

  private usagePause(): EngineStatus["usagePause"] {
    const { usagePauseAt } = this.settings();
    let pause: { reason: string; until: number } | null = null;
    for (const limit of Object.values(this.limits())) {
      const until = limit.resetsAt ?? limit.at + UNKNOWN_RESET_MS;
      if (until <= Date.now() || (pause && pause.until >= until)) continue;
      const name = limit.type.replaceAll("_", " ");
      if (limit.rejected) pause = { reason: `The ${name} limit of your plan has been reached.`, until };
      else if (limit.usingOverage) pause = { reason: `Paid extra usage has started (${name} limit).`, until };
      else if ((limit.utilization ?? 0) >= usagePauseAt) {
        pause = { reason: `${Math.round(limit.utilization! * 100)}% of your plan's ${name} limit is used.`, until };
      }
    }
    return pause;
  }

  status(): EngineStatus {
    const companies = this.store.companies();
    return {
      fake: this.fake,
      runningTurns: [...this.running.values()].filter((run) => run.turnId).length + this.deploys.size,
      queuedJobs:
        this.store.jobs("queued").length +
        companies.filter((company) => company.decorating?.state === "queued").length +
        ERRANDS.flatMap(({ due }) => companies.filter((company) => (due(this, company) ?? Infinity) <= Date.now())).length,
      settings: this.settings(),
      usagePause: this.usagePause(),
      planUsage: Object.fromEntries(
        Object.entries(this.limits()).map(([type, { utilization, resetsAt }]) => [type, { utilization, resetsAt }]),
      ),
    };
  }

  onStatus(listener: (status: EngineStatus) => void): () => void {
    this.statusListeners.add(listener);
    return () => this.statusListeners.delete(listener);
  }

  private isOverBudget(company: Company): boolean {
    return this.todayUsd(company.id) >= company.settings.dailyBudgetUsd;
  }

  todayUsd(companyId: string): number {
    return this.store.usdSince(companyId, new Date().setHours(0, 0, 0, 0));
  }

  // ---- Building blocks shared with tools.ts and workflow.ts

  repo(companyId: string): Repo {
    let repo = this.repos.get(companyId);
    if (!repo) {
      repo = new Repo(this.company(companyId).repoPath, join(this.home, "worktrees", companyId));
      this.repos.set(companyId, repo);
    }
    return repo;
  }

  byRole(companyId: string, role: Agent["role"]): Agent {
    const agent = this.store.agents(companyId).find((member) => member.role === role);
    if (!agent) throw new Error(`This company has no ${role}.`);
    return agent;
  }

  /** Whoever has an optional role now, or null. */
  hired(companyId: string, role: StaffRequest["role"]): Agent | null {
    return this.store.agents(companyId).find((member) => member.role === role && !member.away) ?? null;
  }

  /** What is new in a task compared with its card, or in a card compared with the default branch. */
  async changesOf(card: Card, task: Task | null): Promise<{ base: string; head: string }> {
    const repo = this.repo(card.companyId);
    const head = await repo.tip((task ?? card).branch!);
    const from = task ? card.branch! : this.company(card.companyId).defaultBranch;
    return { base: await repo.mergeBase(await repo.tip(from), head), head };
  }

  /** Whether there is more to check than Markdown. */
  async changesCode(card: Card, task: Task | null): Promise<boolean> {
    const { base, head } = await this.changesOf(card, task);
    return (await this.repo(card.companyId).changedFiles(base, head)).some((file) => !/\.md$/i.test(file));
  }

  enqueue(fields: Pick<Job, "kind" | "agentId" | "cardId"> & Partial<Job>): Job {
    const job: Job = {
      id: crypto.randomUUID(),
      companyId: this.card(fields.cardId).companyId,
      taskId: null,
      state: "queued",
      data: {},
      result: null,
      waitingOn: null,
      nudge: null,
      promptedSession: null,
      reminders: 0,
      continues: 0,
      errors: 0,
      notBefore: 0,
      error: null,
      createdAt: Date.now(),
      ...fields,
    };
    this.store.putJob(job);
    return job;
  }

  /** The job waiting for an answer to this question, if it is still wanted. */
  asker(question: Message): Job | null {
    if (!question.cardId) return null;
    const jobs = this.store.cardJobs(question.cardId);
    return jobs.find((job) => job.waitingOn === question.id && (job.state === "waiting" || job.state === "running" || job.state === "queued")) ?? null;
  }

  /** Stores an answer and lets whoever asked carry on. Call inside a transaction. */
  answer(question: Message, answer: Message): Message {
    const { store } = this;
    const message = { ...answer, replyTo: question.id };
    store.putMessage(message);
    store.putMessage({ ...question, answeredAt: Date.now() });
    const job = this.asker(question);
    // If the turn that asked is still ending, it picks the answer up itself.
    if (job?.state === "waiting") this.resumeWithAnswer(job, message.id);
    if (question.cardId) this.refreshNeedsYou(question.cardId);
    return message;
  }

  resumeWithAnswer(job: Job, messageId: string) {
    this.store.updateJob(job.id, {
      state: "queued",
      result: null,
      waitingOn: null,
      nudge: { type: "answer", messageId },
      reminders: 0,
      continues: 0,
      errors: 0,
    });
    const answeredByOwner = this.store.message(messageId)?.from === "user";
    if (job.kind === "architect.sign_off" && answeredByOwner) this.store.set(`rounds:${job.cardId}`, null);
    if (job.kind === "infosec.check" && answeredByOwner) this.store.set(`security-rounds:${job.cardId}`, null);
    if (!this.isBusy(job.agentId)) this.rest(job.agentId);
  }

  fail(job: Job, error: string) {
    this.store.updateJob(job.id, { state: "failed", error });
    const agent = this.store.agent(job.agentId);
    this.log(job, `${agent?.name ?? "An agent"} couldn't finish: ${error}`, "error");
    this.refreshNeedsYou(job.cardId);
  }

  log(about: { companyId: string; id?: string; cardId?: string; taskId?: string | null; agentId?: string }, text: string, level: "info" | "warn" | "error" = "info") {
    this.store.emit(about.companyId, {
      type: "log",
      level,
      text,
      agentId: about.agentId ?? null,
      cardId: about.cardId ?? about.id ?? null,
      taskId: about.taskId ?? null,
    });
  }

  /**
   * Works out from the stored state whether a card needs the owner, so it can't get out of step.
   * `hold`: what holds back the whole company, if this card is to say so. Left out, it says what it said before.
   */
  refreshNeedsYou(cardId: string, hold?: string | null): Card {
    const card = this.card(cardId);
    const needsYou = this.needsYou(card, hold === undefined ? shownHold(card) : hold);
    if (JSON.stringify(needsYou) === JSON.stringify(card.needsYou)) return card;
    return this.store.updateCard(cardId, { needsYou });
  }

  private needsYou(card: Card, hold: string | null): NeedsYou | null {
    const jobs = this.store.cardJobs(card.id).filter((job) => ["queued", "running", "waiting", "failed"].includes(job.state));
    for (const job of jobs) {
      const question = job.waitingOn ? this.store.message(job.waitingOn) : null;
      if (question?.to === "user" && !question.answeredAt) {
        return { reason: job.data.stuck ? "stuck" : "question", text: question.body, messageId: question.id };
      }
    }
    const failed = jobs.find((job) => job.state === "failed");
    if (failed) {
      const name = this.store.agent(failed.agentId)?.name ?? "An agent";
      return { reason: "failed", text: `${name} couldn't finish. ${failed.error}`, messageId: null };
    }
    const problem = deployProblem(this, card.id);
    if (problem) return { reason: "failed", text: deployFailed(problem), messageId: null };
    const unchecked = checkProblem(this, card.id);
    if (unchecked) return { reason: "failed", text: unchecked, messageId: null };
    if (card.column === "approval") {
      const note = this.store.get<string>(`note:${card.id}`);
      return { reason: "approval", text: note ?? WORK_IS_FINISHED, messageId: null };
    }
    return hold ? { reason: "stuck", text: hold, messageId: null } : null;
  }

  // ---- The scheduler

  /** Looks for work soon. Cheap to call often. */
  poke() {
    if (this.poked || this.stopped || !this.started) return;
    this.poked = true;
    queueMicrotask(() => {
      this.poked = false;
      if (this.stopped) return;
      try {
        this.tick();
      } catch (error) {
        console.error("Scheduling failed, trying again shortly:", error);
        this.wakeAt(Date.now() + 5000);
      }
    });
  }

  private wakeAt(time: number) {
    if (this.timer) clearTimeout(this.timer);
    this.timer = setTimeout(() => this.poke(), Math.min(Math.max(time - Date.now(), 0) + 5, 60 * MINUTE));
  }

  isBusy(agentId: string): boolean {
    for (const run of this.running.values()) if (run.agentId === agentId) return true;
    return false;
  }

  isDeploying(companyId: string): boolean {
    return this.deploys.has(companyId);
  }

  private turnsRunning(): number {
    return [...this.running.values()].filter((run) => run.turnId && !run.beside).length + this.deploys.size;
  }

  /** Takes a place among the turns, because it builds too. The owner has approved it, so nothing else holds it back. */
  private startDeploy(company: Company) {
    if (this.isDeploying(company.id)) return;
    if (!company.settings.deployCommand) return settleDeploy(this, company.id, false);
    if (!deployDue(this, company.id) || this.turnsRunning() >= this.settings().maxConcurrentTurns) return;
    const abort = new AbortController();
    const done = deploy(this, company, this.home, abort.signal)
      .catch((error) => console.error("A deploy went wrong:", error))
      .finally(() => {
        this.deploys.delete(company.id);
        this.poke();
      });
    this.deploys.set(company.id, { abort, done });
  }

  private tick() {
    const { store } = this;
    const now = Date.now();
    const pause = this.usagePause();
    const { maxConcurrentTurns } = this.settings();
    const wake: number[] = [now + 60 * MINUTE];
    if (pause?.until) wake.push(pause.until);

    const mayStart = new Set<string>();
    const lacksFolders = new Set<string>();
    for (const company of store.companies()) {
      const overBudget = this.isOverBudget(company);
      if (overBudget) wake.push(new Date().setHours(24, 0, 0, 0));
      const missing = folderHold(this, company);
      if (missing) {
        lacksFolders.add(company.id);
        wake.push(now + this.lookAgainMs);
      }
      this.showHold(company, this.budgetHold(company) ?? missing);
      for (const agent of overBudget || pause ? [] : this.talkers(company.id)) {
        const due = chatDue(this, agent);
        if (due !== null && due > now) wake.push(due);
        else if (due !== null) startChat(this, company, agent);
      }
      if (company.paused || overBudget || pause) continue;
      mayStart.add(company.id);
      if (!missing) this.startNextCard(company);
    }

    for (const company of store.companies()) this.startDeploy(company);
    startChecks(this, (companyId) => lacksFolders.has(companyId), () => this.turnsRunning() < maxConcurrentTurns);

    const queued = store.jobs("queued");
    for (const job of [...queued.filter((job) => job.kind === "answer"), ...queued.filter((job) => job.kind !== "answer")]) {
      if (this.isBusy(job.agentId)) continue;
      // The agent's part is done and only the last step was cut short. Nothing holds that back.
      if (job.result) {
        this.begin(job);
        continue;
      }
      if (!mayStart.has(job.companyId) || this.turnsRunning() >= maxConcurrentTurns) continue;
      if (lacksFolders.has(job.companyId) && needsFolders(this, job)) continue;
      if (job.notBefore > now) {
        wake.push(job.notBefore);
        continue;
      }
      if (job.kind === "dev.work" && !this.dependenciesMerged(job.taskId!)) continue;
      this.begin(job);
    }

    // After the cards. One at a time, so designers don't take every place.
    for (const company of store.companies()) {
      if (pause || this.isBusy(DESIGNER) || this.turnsRunning() >= maxConcurrentTurns) break;
      const due = designerDue(this, company);
      if (due === null || this.isOverBudget(company)) continue;
      if (due > now) wake.push(due);
      else startDesigner(this, company);
    }
    for (const { due: dueOf, start } of ERRANDS) {
      for (const company of store.companies()) {
        const due = mayStart.has(company.id) ? dueOf(this, company) : null;
        if (due === null) continue;
        if (due > now) wake.push(due);
        else if (this.turnsRunning() < maxConcurrentTurns) start(this, company);
      }
    }
    for (const company of store.companies()) {
      giveWay(this, company);
      const due = janitorDue(this, company);
      if (due === null) continue;
      if (due > now) wake.push(due);
      else startCleaning(this, company).catch(() => {}); // What went wrong is in the log already.
    }

    this.cleanUp();
    this.wakeAt(Math.min(...wake));
    this.broadcastStatus();
  }

  private broadcastStatus() {
    const status = this.status();
    const text = JSON.stringify(status);
    if (text === this.lastStatus) return;
    this.lastStatus = text;
    for (const listener of this.statusListeners) listener(status);
  }

  private dependenciesMerged(taskId: string): boolean {
    return this.store.task(taskId)!.dependsOn.every((id) => this.store.task(id)?.status === "merged");
  }

  /** Cards leave the inbox in order, one at a time, when the PM has nothing else to do. */
  private startNextCard(company: Company) {
    const { store } = this;
    const card = store.cards(company.id).find((other) => other.column === "inbox");
    if (!card) return;
    const pm = this.byRole(company.id, "pm");
    if (this.isBusy(pm.id) || store.jobs("queued").some((job) => job.agentId === pm.id)) return;
    store.tx(() => {
      store.updateCard(card.id, { column: "pm_review" });
      this.enqueue({ kind: "pm.review", agentId: pm.id, cardId: card.id });
      this.refreshNeedsYou(card.id, null);
    });
  }

  /** What to say while the budget is used up, and on which card: the one that would go next. */
  private budgetHold(company: Company): { cardId: string; text: string } | null {
    if (!this.isOverBudget(company)) return null;
    const cardId =
      this.store.jobs("queued").find((job) => job.companyId === company.id)?.cardId ??
      this.store.cards(company.id).find((card) => card.column === "inbox")?.id;
    const text = `Today's budget of $${company.settings.dailyBudgetUsd} is used up. Raise it in the settings, or work carries on tomorrow.`;
    return cardId ? { cardId, text } : null;
  }

  /** Only one card says what holds back the company. */
  private showHold(company: Company, hold: { cardId: string; text: string } | null) {
    for (const card of this.store.cards(company.id)) if (shownHold(card) && card.id !== hold?.cardId) this.refreshNeedsYou(card.id, null);
    if (hold) this.refreshNeedsYou(hold.cardId, hold.text);
  }

  // ---- Running one job

  private begin(job: Job) {
    const { store } = this;
    const turnId = job.result ? null : crypto.randomUUID();
    const run: Run = {
      jobId: job.id,
      agentId: job.agentId,
      cardId: job.cardId,
      turnId,
      cwd: null,
      abort: new AbortController(),
      lastSign: Date.now(),
      done: Promise.resolve(),
    };
    this.running.set(job.id, run);
    try {
      store.tx(() => {
        store.updateJob(job.id, { state: "running" });
        if (!turnId) return;
        store.putTurn({
          id: turnId,
          companyId: job.companyId,
          agentId: job.agentId,
          cardId: job.cardId,
          taskId: job.taskId,
          job: job.kind,
          startedAt: Date.now(),
          endedAt: null,
          outcome: null,
          error: null,
          usage: null,
        });
        if (job.kind === "dev.work" || job.kind === "dev.fix") {
          if (store.task(job.taskId!)!.status !== "in_progress") store.updateTask(job.taskId!, { status: "in_progress" });
        }
        store.setActivity(job.agentId, { state: "thinking", detail: null, cardId: job.cardId, taskId: job.taskId });
      });
    } catch (error) {
      this.running.delete(job.id);
      throw error;
    }
    run.done = this.execute(run).finally(() => {
      this.running.delete(job.id);
      if (this.stopped) return;
      this.cleanupSkipped.delete(job.cardId);
      this.rest(job.agentId);
      this.poke();
    });
  }

  private async execute(run: Run): Promise<void> {
    const { store } = this;
    try {
      if (run.turnId) {
        const result = await this.runTurn(run).catch(failedTurn);
        if (this.stopped) return;
        this.endTurn(run, result);
      }
      const job = store.job(run.jobId);
      if (job?.state === "running" && job.result) await finishJob(this, job);
    } catch (error) {
      if (this.stopped) return;
      const job = store.job(run.jobId);
      // The result is kept, so a retry repeats only the step that failed.
      if (job?.state === "running") store.tx(() => this.fail(job, messageOf(error)));
    }
  }

  private async runTurn(run: Run): Promise<RunResult> {
    const { store } = this;
    const start = store.job(run.jobId)!;
    const company = this.company(start.companyId);
    const limits = JOB_LIMITS[start.kind];

    const { cwd, conflicts } = await this.repo(company.id).lock(() => this.prepare(run, start));
    if (this.stopped) throw new Error("The server is stopping.");
    if (run.abort.signal.aborted) throw new Error("The turn was stopped before it began.");
    const tools = toolsFor(this, run, start);
    const agent = store.agent(start.agentId)!;
    const scope = this.sessionScope(start);
    const session = store.session(agent.id, scope);
    const context = await this.promptContext(start, agent, cwd, conflicts, run.abort.signal);
    const knowsJob = session !== null && session === start.promptedSession;
    const prompt = knowsJob
      ? followUpPrompt(context, tools.filter((tool) => !tool.name.startsWith("ask_")).map((tool) => tool.name))
      : fullPrompt(context) + (start.nudge?.type === "continue" ? `\n\n## Note\n\n${start.nudge.why} Some of this may be done already; check before you start.` : "");
    if (this.stopped) throw new Error("The server is stopping.");
    if (run.abort.signal.aborted) throw new Error("The turn was stopped before it began.");

    const isLive = () => !this.stopped && this.running.get(run.jobId) === run && store.job(run.jobId)?.state === "running";
    return this.runAgent(run, company, limits, {
      role: agent.role,
      model: agent.model,
      effort: agent.effort,
      systemPrompt: systemPrompt(agent, company, context.team, limits.access),
      prompt,
      cwd,
      resumeSessionId: session,
      tools,
      onSession: (sessionId) => {
        if (!isLive()) return;
        store.tx(() => {
          store.setSession(agent.id, scope, sessionId);
          store.updateJob(run.jobId, { promptedSession: sessionId });
        });
      },
      onActivity: (state, detail) => {
        if (isLive()) store.setActivity(agent.id, { state, detail: detail && cap(detail, 200), cardId: start.cardId, taskId: start.taskId });
      },
    });
  }

  /** Runs one turn within the company's settings and the given limits. */
  async runAgent(
    run: Run,
    company: Company,
    limits: { access: Access; maxTurns: number; maxUsd: number },
    request: TurnRequest,
  ): Promise<RunResult> {
    const { maxConcurrentTurns, turnMemoryGb } = this.settings();
    const left = company.settings.dailyBudgetUsd - this.todayUsd(company.id);
    run.lastSign = Date.now();
    const turn = this.runner.run({
      ...request,
      access: limits.access,
      allowedDomains: company.settings.allowedDomains,
      readPaths: company.settings.readPaths,
      writePaths: company.settings.writePaths,
      localPorts: company.settings.localPorts ?? [],
      concurrentTurns: maxConcurrentTurns,
      turnMemoryGb,
      maxTurns: limits.maxTurns,
      maxBudgetUsd: Math.min(limits.maxUsd, Math.max(left, 0.25)),
      signal: run.abort.signal,
      onSession: (sessionId) => {
        run.lastSign = Date.now();
        request.onSession(sessionId);
      },
      onActivity: (state, detail) => {
        run.lastSign = Date.now();
        request.onActivity(state, detail);
      },
      onUsageLimit: (limit) => {
        run.lastSign = Date.now();
        this.noteLimit(limit);
      },
    });
    return Promise.race([turn, this.givesUp(run)]);
  }

  /** Runs a command the way agents of the company run theirs. */
  runCommand(run: Run, companyId: string, command: string): Promise<CommandResult> {
    const { maxConcurrentTurns, turnMemoryGb } = this.settings();
    const { allowedDomains, readPaths, writePaths, localPorts = [] } = this.company(companyId).settings;
    run.lastSign = Date.now();
    return this.runner.command({
      command, cwd: run.cwd!, allowedDomains, readPaths, writePaths, localPorts,
      concurrentTurns: maxConcurrentTurns, turnMemoryGb, signal: run.abort.signal,
    });
  }

  /** The PM, the Architect and InfoSec keep one session per card, the others one per task. */
  private sessionScope(job: Job): string {
    const role = this.store.agent(job.agentId)!.role;
    return job.taskId && role !== "architect" && role !== "pm" ? job.taskId : job.cardId;
  }

  /** Resolves when a turn was told to stop and still hasn't a while later. */
  private givesUp(run: Run): Promise<never> {
    return new Promise((_, reject) => {
      run.abort.signal.addEventListener("abort", () => {
        setTimeout(() => reject(new Error("The turn was told to stop and didn't.")), 8000).unref();
      });
    });
  }

  private checkSilence() {
    for (const run of this.running.values()) {
      if (run.turnId && Date.now() - run.lastSign > this.silenceMs) run.abort.abort();
    }
  }

  /** Writes down how a turn went, and that a plan limit ended it. Call inside a transaction. */
  recordTurn(run: Run, result: RunResult) {
    const turn = this.store.turn(run.turnId!);
    if (turn) {
      this.store.putTurn({ ...turn, endedAt: Date.now(), outcome: result.outcome, error: result.error, usage: result.usage });
    }
    if (result.outcome === "rate_limited" && !this.usagePause()) {
      this.noteLimit({ type: "plan", utilization: null, resetsAt: null, rejected: true, usingOverage: false });
    }
  }

  /** Records how a turn went, and without a result from the agent, decides whether it gets another go. */
  private endTurn(run: Run, result: RunResult) {
    const { store } = this;
    store.tx(() => {
      this.recordTurn(run, result);
      const job = store.job(run.jobId);
      if (job?.state !== "running") return;
      if (job.result) return;
      const again = (patch: Partial<Job>) => store.updateJob(job.id, { state: "queued", ...patch });
      // A turn cut short may not have taken in what it was told, so that is sent again.
      const heard = result.usage !== null && result.usage.outputTokens > 0;
      const resend = (why: string): Partial<Job> => ({
        nudge: job.nudge?.type === "answer" ? job.nudge : { type: "continue", why },
        promptedSession: heard ? job.promptedSession : null,
      });
      switch (result.outcome) {
        case "completed":
          if (job.reminders < 1) again({ reminders: 1, nudge: { type: "reminder" } });
          else this.fail(job, "The turn ended twice without a result.");
          return;
        case "rate_limited":
          again(resend("You were stopped by a usage limit, which has reset."));
          return;
        case "max_turns":
        case "budget":
          if (job.continues < 1) {
            again({ continues: 1, nudge: { type: "continue", why: "You reached the limit for one turn. This is the last extension, so finish the essentials." } });
          }
          else this.fail(job, result.outcome === "budget" ? "The job went over its cost limit twice." : "The job needed more steps than allowed, twice.");
          return;
        default: {
          const why = result.error ?? (result.outcome === "aborted" ? "The agent stopped responding." : "Something went wrong.");
          // The old session may be what's broken, so the retry starts a new one with the whole job.
          // The runner gives no session back when it is gone or can't be used again.
          const sessionGone = !heard || result.sessionId === null;
          if (sessionGone) store.setSession(job.agentId, this.sessionScope(job), null);
          if (job.errors < 1) again({ errors: 1, notBefore: Date.now() + this.retryDelayMs, ...resend("The last turn was cut off by an error.") });
          else this.fail(job, `It went wrong twice. The last error: ${cap(why, 1000)}`);
        }
      }
    });
  }

  /** What an agent shows while it isn't working. */
  rest(agentId: string) {
    const { store } = this;
    const job = store.jobs("waiting").find((waiting) => waiting.agentId === agentId);
    const question = job?.waitingOn ? store.message(job.waitingOn) : null;
    if (!job || !question) {
      store.setActivity(agentId, { state: "idle", detail: null, cardId: null, taskId: null });
      return;
    }
    const who = question.to === "user" ? "you" : (store.agent(question.to)?.name ?? "a colleague");
    store.setActivity(agentId, { state: "waiting", detail: `Waiting for ${who}`, cardId: job.cardId, taskId: job.taskId });
  }

  // ---- Working folders

  cardPath(card: Card) {
    return join(this.repo(card.companyId).worktreeRoot, `card-${card.number}`);
  }
  taskPath(card: Card, task: Task) {
    return join(this.repo(card.companyId).worktreeRoot, `card-${card.number}-task-${task.number}`);
  }

  /** Gets a job's folder into the state it should start from. Safe to repeat. Runs inside the repository lock. */
  private async prepare(run: Run, job: Job): Promise<{ cwd: string; conflicts: string[] }> {
    const { store } = this;
    const company = this.company(job.companyId);
    const repo = this.repo(company.id);
    let card = this.card(job.cardId);
    const path = this.cardPath(card);
    const isOver = isMerged(card) || card.column === "cancelled";
    run.cwd = path;

    if (isOver) {
      // The branch is gone. A question about the card is answered from the default branch.
      await this.worktree(run, path, null, company.defaultBranch, null);
      return { cwd: path, conflicts: [] };
    }
    if (!card.branch) {
      // Recorded before it is made, so a crash in between can't leave a branch nobody knows about.
      card = store.updateCard(card.id, { branch: await repo.freeBranch(`compainy/card-${card.number}`) });
    }
    await this.worktree(run, path, card.branch!, company.defaultBranch, [company.repoPath]);
    // Nothing has been built yet. A message to the Architect may have made the branch long ago, from an older state.
    if (job.kind === "pm.review") await repo.restart(path, company.defaultBranch);
    // What their commands leave here would end up in the PM's commit. See finishJob for afterwards.
    if (["uiux.mockup", "qa.reproduce", "infosec.check"].includes(job.kind) && !job.promptedSession) await repo.discardChanges(path);
    const layOut = async (cwd: string) => {
      if (!job.promptedSession) await layOutPictures(this.home, cwd, this.mockupFor(job)?.pictures ?? []);
    };
    if (!job.taskId || !["dev.work", "dev.fix", "reviewer.review", "qa.test"].includes(job.kind)) {
      // Somebody else may be working in this folder while a question is answered.
      if (job.kind !== "answer") await layOut(path);
      return { cwd: path, conflicts: [] };
    }

    let task = store.task(job.taskId)!;
    const taskPath = this.taskPath(card, task);
    run.cwd = taskPath;
    if (!task.branch) {
      task = store.updateTask(task.id, { branch: await repo.freeBranch(`compainy/card-${card.number}-task-${task.number}`) });
    }
    await this.worktree(run, taskPath, task.branch!, card.branch!, [path, company.repoPath]);
    if (job.kind === "qa.test") {
      if (!job.promptedSession) await repo.discardChanges(taskPath);
    } else if (job.data.mergeFrom) {
      await repo.startMerge(taskPath, job.data.mergeFrom === "card" ? card.branch! : company.defaultBranch);
    }
    await layOut(taskPath);
    return { cwd: taskPath, conflicts: job.data.mergeFrom ? await repo.conflictedFiles(taskPath) : [] };
  }

  /** The card's folder with what is committed, and what git ignores. Runs inside the repository lock. */
  async cleanCardFolder(run: Run, card: Card) {
    const { defaultBranch, repoPath } = this.company(card.companyId);
    const path = this.cardPath(card);
    await this.worktree(run, path, card.branch!, defaultBranch, [repoPath]);
    await this.repo(card.companyId).discardChanges(path);
  }

  /** The agreed mock-up, for whoever has to look at it to do this job. */
  private mockupFor(job: Job): Card["mockup"] {
    const task = job.taskId ? this.store.task(job.taskId) : null;
    const theirs = ["dev.work", "dev.fix", "reviewer.review", "qa.test"].includes(job.kind) && this.store.agent(task!.assigneeId)?.role === "uiux";
    return theirs || job.kind === "architect.design" || job.kind === "architect.sign_off" ? this.card(job.cardId).mockup : null;
  }

  /** `cloneFrom`: where to look for the company's copyPaths, in order. Null for a folder nobody builds in. */
  private async worktree(run: Run, path: string, branch: string | null, base: string, cloneFrom: string[] | null) {
    const { companyId } = this.card(run.cardId);
    const repo = this.repo(companyId);
    const ready = this.store.get(`ready:${path}`) !== null;
    if (ready && existsSync(path)) return;
    this.store.set(`ready:${path}`, null);
    await repo.ensureWorktree(path, branch, base, true);
    if (cloneFrom) {
      for (const folder of this.company(companyId).settings.copyPaths) {
        if (this.stopped || run.abort.signal.aborted) throw new Error("The turn was stopped before it began.");
        const from = cloneFrom.find((place) => existsSync(join(place, folder))) ?? cloneFrom.at(-1)!;
        const problem = await repo.cloneInto(path, from, folder, run.abort.signal).catch(messageOf);
        if (this.stopped || run.abort.signal.aborted) throw new Error("The turn was stopped before it began.");
        if (problem) this.log({ companyId, cardId: run.cardId, agentId: run.agentId }, `The build starts cold, because ${problem}.`, "warn");
      }
    }
    this.store.set(`ready:${path}`, true);
  }

  /** Removes folders and branches of merged and cancelled work, once nobody is in them. */
  private cleanUp() {
    for (const cardId of this.store.keys("cleanup:")) {
      if (this.cleanupSkipped.has(cardId)) continue;
      this.cleanupSkipped.add(cardId);
      const repo = this.repo(this.card(cardId).companyId);
      const work = repo
        .lock(() => this.cleanUpCard(cardId))
        .then(async (done) => {
          this.inBackground(repo.emptyTrash());
          if (this.stopped) return;
          // Otherwise someone is still in there. Their run lifts the skip when it ends.
          if (!done) return;
          this.cleanupSkipped.delete(cardId);
          this.store.set(`cleanup:${cardId}`, null);
        })
        .catch((error) => {
          // Left for the next start.
          if (!this.stopped) this.log(this.card(cardId), `Couldn't tidy up after card ${this.card(cardId).number}: ${messageOf(error)}`, "warn");
        });
      this.inBackground(work);
    }
  }

  private async cleanUpCard(cardId: string): Promise<boolean> {
    if (this.stopped) return false;
    const { store } = this;
    const card = this.card(cardId);
    const repo = this.repo(card.companyId);
    const isOver = isMerged(card) || card.column === "cancelled";
    const inUse = (path: string) => [...this.running.values()].some((run) => run.cwd === path || (run.cwd === null && run.cardId === cardId));
    let complete = true;
    const remove = async (path: string, branch: string | null) => {
      if (inUse(path)) {
        complete = false;
        return;
      }
      store.set(`ready:${path}`, null);
      await repo.removeWorktree(path);
      if (branch) await repo.deleteBranch(branch);
    };
    for (const task of store.tasks(cardId)) {
      if (task.status === "merged" || task.status === "cancelled") await remove(this.taskPath(card, task), task.branch);
      if (this.stopped) return false;
    }
    if (isOver) await remove(this.cardPath(card), card.branch);
    return complete;
  }

  // ---- Prompt material

  private async promptContext(job: Job, agent: Agent, cwd: string, conflicts: string[], signal: AbortSignal): Promise<PromptContext> {
    const { store } = this;
    const card = this.card(job.cardId);
    const task = job.taskId ? store.task(job.taskId) : null;
    return {
      job,
      agent,
      team: store.agents(job.companyId),
      company: this.company(job.companyId),
      card,
      task,
      tasks: store.tasks(card.id),
      messages: store.cardMessages(card.id),
      mockup: this.mockupFor(job),
      repoInstructions: await this.repoInstructions(cwd),
      diff: await this.promptDiff(job, card, task),
      vulnerabilities: job.kind === "infosec.check" ? await this.scanCard(card, signal) : null,
      passedCheck: passedCheck(this, card.id),
      conflicts,
    };
  }

  private async promptDiff(job: Job, card: Card, task: Task | null): Promise<string | null> {
    const ofTask = ["reviewer.review", "qa.test", "architect.escalation", "architect.settle"].includes(job.kind);
    if (!ofTask && !["architect.sign_off", "infosec.check", "pm.wrap_up"].includes(job.kind)) return null;
    const { base, head } = await this.changesOf(card, ofTask ? task : null);
    const { patch, truncated } = await this.repo(card.companyId).diff(base, head, 60_000);
    return truncated ? `${patch}\n[Cut here. Look at the files for the rest.]` : patch;
  }

  private async scanCard(card: Card, signal: AbortSignal): Promise<string | null> {
    const { base, head } = await this.changesOf(card, null);
    return scanDependencies(this.repo(card.companyId), base, head, join(this.home, "vulnerabilities"), signal);
  }

  /** The repository's CLAUDE.md and AGENTS.md. Often one is a copy of the other, or a link to it. */
  async repoInstructions(cwd: string): Promise<PromptContext["repoInstructions"]> {
    const found: PromptContext["repoInstructions"] = [];
    for (const name of ["CLAUDE.md", "AGENTS.md"]) {
      // An agent could have made it a link to something outside the repository.
      const path = await realpath(join(cwd, name)).catch(() => null);
      if (!path?.startsWith(cwd + sep) || !(await lstat(path)).isFile()) continue;
      const text = (await readFile(path, "utf8")).trim();
      if (text && !found.some((other) => other.text === text)) found.push({ name, text });
    }
    return found;
  }
}
