// The engine decides whose turn it is. It is a state machine over the store:
// a job's tool call records a result, and when the turn ends the result moves the
// work on. Anything in memory here can be lost at any moment without harm.
import { existsSync } from "node:fs";
import { lstat, readdir, readFile, realpath } from "node:fs/promises";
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
  Message,
  NeedsYou,
  SendMessageRequest,
  Settings,
  StaffRequest,
  Role,
  Task,
  TaskStatus,
  UpdateAgentRequest,
  UpdateCompanyRequest,
  Worker,
} from "../../shared/types.ts";
import { DESIGNER, isInTheWay, isWorker } from "../../shared/types.ts";
import { messageOf, Refusal } from "../errors.ts";
import { checkBaseBranch, hasFiles, openRepo, Repo } from "../git.ts";
import { layOutPictures } from "../pictures.ts";
import type { Access, AgentRunner, CommandResult, RunRequest, RunResult, UsageLimit } from "../runner/types.ts";
import { type Checker, CHECKS, isCheck, type Job, type Store } from "../store.ts";
import { chatDue, say, startChat } from "./chat.ts";
import { checkProblem, dropCheck, isCheckOpen, passedCheck, retryCheck, startChecks } from "./check.ts";
import { isLockfile, scanDependencies } from "./dependencies.ts";
import { deploy, deployDue, deployFailed, deployProblem, isLanded, retryDeploy, settleDeploy, stopDeployFix } from "./deploy.ts";
import { askDesigner, designerDue, recoverDesigner, startDesigner } from "./designer.ts";
import { folderHold, needsFolders } from "./folders.ts";
import { dismissJanitor, giveWay, janitorDue, startCleaning } from "./janitor.ts";
import { DEFAULT_COMPANY_SETTINGS, DEFAULT_SETTINGS, GRACE_MS, JOB_LIMITS, LOOK_AGAIN_MS, RETRY_DELAY_MS, SILENCE_MS, UNKNOWN_RESET_MS } from "./limits.ts";
import { cap, followUpPrompt, fullPrompt, type PromptContext, systemPrompt } from "./prompts.ts";
import { checkPaths } from "./settings.ts";
import { currentVerdicts } from "./report.ts";
import { missingDeveloper, newAgent, newTeam } from "./team.ts";
import { toolsFor } from "./tools.ts";
import { checkBeforeMerge, finishJob, roundOf, sendBackForMerge, sendBackForOwner } from "./workflow.ts";

const MINUTE = 60_000;

/** Its branch is part of the default branch now. */
const isMerged = (card: Card) => card.column === "deploying" || card.column === "done";

/** What a card that waits for approval says when there is nothing special about it. */
export const WORK_IS_FINISHED = "The work is finished. Approve it, or ask for changes.";

/** What the card says about a hold on the whole company, such as a used-up budget. Anybody else who is stuck has sent a message. */
const shownHold = ({ needsYou }: Card) => (needsYou?.reason === "stuck" && needsYou.messageId === null ? needsYou.text : null);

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
/** What a turn may do and reach, and how far it may go. */
type TurnBounds = Pick<RunRequest, "access" | "allowedDomains" | "readPaths" | "writePaths" | "localPorts" | "maxTurns" | "maxBudgetUsd">;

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
      this.retireFormerRoles();
      for (const { id } of store.companies()) {
        const developer = missingDeveloper(id, store.agents(id));
        if (developer) store.putAgent(developer);
      }
      for (const company of store.companies()) {
        for (const agent of store.agents(company.id)) this.rest(agent.id);
        // Its check runs again, but maybe not at once.
        for (const card of store.cards(company.id)) if (card.checking) store.updateCard(card.id, { checking: false });
      }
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

  /**
   * Nobody with a former role works here, and no card waits for them. What InfoSec still had to
   * check is skipped, like the part of anybody who is let go. Cards used to be split into tasks that
   * an Architect gave to several developers, and nobody can go on with that, so those in the middle
   * of it start again. Changes nothing when it has been done. Call inside a transaction.
   */
  private retireFormerRoles() {
    const { store } = this;
    for (const { id: companyId } of store.companies()) {
      const former = store.agents(companyId).filter((agent) => !isWorker(agent));
      for (const agent of former) if (!agent.away) store.putAgent({ ...agent, away: true });
      for (const card of store.cards(companyId)) {
        const { id: cardId, column } = card;
        const jobs = store.cardJobs(cardId).filter(({ state }) => state !== "done" && state !== "cancelled");
        const kept = jobs.filter(({ kind, agentId }) => kind in JOB_LIMITS && !former.some(({ id }) => id === agentId));
        const skipped = jobs.filter(({ kind, data }) => !(kind in JOB_LIMITS) && isCheck(kind) && data.round);
        // Only former roles had work left on it, so nobody would ever go on.
        const isStranded = jobs.length > 0 && !(kept.length || skipped.length || isCheckOpen(this, cardId));
        // Whoever builds or checks a card today has its one task, which has the card's id.
        // An old card has none either when it was approved and only its last check is left.
        const isOld = (column === "in_progress" || (column === "qa" && !card.merging)) && !store.task(cardId);
        const startsAgain = isOld || (isStranded && ["pm_review", "design", "in_progress", "qa"].includes(column));
        for (const job of jobs) {
          if (startsAgain || !(kept.includes(job) || skipped.includes(job))) store.updateJob(job.id, { state: "cancelled" });
          else if (skipped.includes(job)) store.updateJob(job.id, { state: "queued", result: { type: "skipped" }, waitingOn: null });
        }
        if (startsAgain) {
          for (const task of store.tasks(cardId)) if (task.status !== "merged") store.updateTask(task.id, { status: "cancelled" });
          dropCheck(this, cardId);
          store.set(`cleanup:${cardId}`, true);
          store.updateCard(cardId, { column: "inbox", requirements: null, reproduction: null, design: null, security: null, checking: false });
          this.log(card, `Card ${card.number} starts again from the inbox, because one developer builds the whole card now.`, "warn");
        }
        this.refreshNeedsYou(cardId);
      }
    }
  }

  /** What the last process had no time to put away. */
  private async clearUp(company: Company) {
    try {
      const repo = this.repo(company.id);
      for (const path of this.store.keys("ready:")) {
        if (path.startsWith(repo.worktreeRoot + sep)) await repo.clearStaleLocks(path);
      }
      for (const { branch } of this.store.cards(company.id)) {
        if (branch) await repo.clearStaleBranchLock(branch);
      }
      // Whatever isn't a card's was for one turn, and nobody is in it any more.
      for (const name of await readdir(repo.worktreeRoot).catch(() => [])) {
        if (!name.startsWith("card-")) await repo.removeWorktree(join(repo.worktreeRoot, name));
      }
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

  async diff(cardId: string): Promise<CardDiff> {
    const card = this.card(cardId);
    const repo = this.repo(card.companyId);
    const merged = this.store.get<{ base: string; head: string }>(`merged:${cardId}`);
    if (isMerged(card) && merged) return repo.diff(merged.base, merged.head, 1_000_000);
    if (!card.branch || !(await repo.branchExists(card.branch))) return { patch: "", truncated: false };
    const { base, head } = await this.changesOf(card);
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
      const known = team.filter(isWorker).find((member) => member.role === role);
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
      if (role === "janitor") dismissJanitor(this, agent);
      if (!this.isBusy(agent.id)) this.rest(agent.id);
      return store.agent(agent.id)!;
    });
  }

  /** Checks and mock-ups can be skipped, but what somebody is building has to be finished by them. */
  private refuseUnfinishedWork(agent: Agent) {
    const cards = this.store.cards(agent.companyId).filter(({ id, column }) => ["in_progress", "qa"].includes(column) && this.store.task(id)?.assigneeId === agent.id);
    if (!cards.length) return;
    throw new Refusal(`${agent.name} is still building ${cards.map(({ number, title }) => `card ${number} ("${title}")`).join(" and ")}. Let them go once that is finished, or cancel it first.`);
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
        report: null,
        branch: null,
        createdAt: now,
        updatedAt: now,
      };
      this.store.putCard(card);
      return card;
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
        const asker = this.store.cardJobs(cardId).find(({ waitingOn, state }) => waitingOn === question.id && ["waiting", "running", "queued"].includes(state));
        if (!asker) throw new Refusal("Nobody is waiting for that answer any more.");
        const answer = newMessage({ ...fields, to: question.from, taskId: question.taskId, kind: "answer", replyTo: question.id });
        this.store.putMessage(answer);
        this.store.putMessage({ ...question, answeredAt: Date.now() });
        // If the turn that asked is still ending, it picks the answer up itself.
        if (asker.state === "waiting") this.resumeWithAnswer(asker, answer.id);
        this.refreshNeedsYou(cardId);
        return answer;
      }

      const agent = this.store.agent(input.to);
      if (!agent || agent.companyId !== card.companyId) throw new Refusal("That agent doesn't work here.", 404);

      if (agent.role !== "pm" && agent.id !== this.developerOf(card).id) {
        throw new Refusal("You can write to the Project Manager or to the developer of the card. They pass things on.", 400);
      }
      // The PM can do something about it, whatever it is.
      if (agent.role === "pm") return say(this, agent.companyId, cardId, input.body);
      const message = newMessage({ ...fields, to: agent.id, kind: "chat" });
      this.store.putMessage(message);
      this.enqueue({ kind: "answer", agentId: agent.id, cardId, data: { messageId: message.id } });
      return message;
    });
  }

  /** Says something to the PM that isn't about a card. */
  tell(companyId: string, body: string): Message {
    this.company(companyId);
    return say(this, companyId, null, body);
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
      await this.land(cardId, true);
      return this.card(cardId);
    });
  }

  /**
   * Merges a finished card, inside the repository lock. If the default branch has moved since the check
   * passed, the check runs once more first: two cards that each work alone can break together, even if
   * git finds no conflict. Throws when the owner's checkout is in the way. `approved`: by the owner.
   */
  async land(cardId: string, approved: boolean, alsoInTx: () => void = () => {}): Promise<void> {
    const card = this.card(cardId);
    const { defaultBranch, settings } = this.company(card.companyId);
    if (await this.mergeCard(cardId, alsoInTx, Boolean(settings.checkCommand))) return;
    const repo = this.repo(card.companyId);
    // They should hear that now, and not after the check.
    await repo.readyForMerge(defaultBranch);
    const head = await repo.tip(card.branch!);
    this.store.tx(() => {
      alsoInTx();
      checkBeforeMerge(this, cardId, head, approved);
    });
  }

  /**
   * Merges a finished card into the default branch, inside the repository lock.
   * If the default branch has moved in a way that conflicts, its developer sorts
   * that out. Throws when the owner's checkout is in the way. With `needsLatest`, false means that
   * the default branch has something the card wasn't checked with, and that nothing was changed.
   */
  async mergeCard(cardId: string, alsoInTx: () => void, needsLatest: boolean): Promise<boolean> {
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
      needsLatest,
    );
    if (result.status === "behind") {
      store.set(`merged:${cardId}`, null);
      return false;
    }
    store.tx(() => {
      alsoInTx();
      if (result.status !== "conflict") {
        store.updateCard(cardId, { column: company.settings.deployCommand ? "deploying" : "done", merging: false, fixingDeploy: false });
        isLanded(this, cardId);
        store.set(`note:${cardId}`, null);
        store.set(`cleanup:${cardId}`, true);
        this.log(card, `Card ${card.number} was merged into ${company.defaultBranch}.`);
      } else {
        store.set(`merged:${cardId}`, null);
        sendBackForMerge(this, cardId, head);
        this.log(card, `Card ${card.number} conflicts with ${company.defaultBranch}, in ${result.files.join(", ")}. The developer sorts it out.`);
      }
      this.refreshNeedsYou(cardId);
    });
    return true;
  }

  /** Everybody who can build any card, in the order they came. */
  private developers(companyId: string): Worker[] {
    return this.store.agents(companyId).filter(isWorker).filter(({ role, away }) => role === "senior_dev" && !away);
  }

  /** Who gets the next card: the developer with the fewest that aren't finished. */
  nextDeveloper(companyId: string): Worker {
    const open = this.store.cards(companyId).filter(({ column }) => ["design", "in_progress", "qa"].includes(column)).map(({ id }) => this.store.task(id)?.assigneeId);
    const load = ({ id }: Agent) => open.filter((assigneeId) => assigneeId === id).length;
    return this.developers(companyId).sort((a, b) => load(a) - load(b))[0]!;
  }

  /** The cards that have to be finished before anybody starts to build this one. */
  inTheWay(card: Card): Card[] {
    return (card.waitsFor ?? []).map((id) => this.card(id)).filter(isInTheWay);
  }

  /** Whether nobody can start to build a card before another one is finished, also by way of a third. */
  waitsOn(card: Card, otherId: string): boolean {
    return this.inTheWay(card).some((first) => first.id === otherId || this.waitsOn(first, otherId));
  }

  /** Whoever built the card, or would now. */
  developerOf(card: Card): Worker {
    const task = this.store.task(card.id);
    const agent = task && this.store.agent(task.assigneeId);
    return agent && isWorker(agent) && !agent.away ? agent : this.byRole(card.companyId, "senior_dev");
  }

  /**
   * Gives somebody the whole card. Its one task has the card's id, so there can't be two. An old
   * card with several tasks gets it when there is more to do on it. Call inside a transaction.
   */
  assign(cardId: string, { id: assigneeId }: Agent, status: TaskStatus): Task {
    const { store } = this;
    if (store.task(cardId)) return store.updateTask(cardId, { assigneeId, status });
    const { companyId, title } = this.card(cardId);
    const now = Date.now();
    const task: Task = {
      id: cardId,
      companyId,
      cardId,
      number: Math.max(0, ...store.tasks(cardId).map((other) => other.number)) + 1,
      title,
      description: "",
      assigneeId,
      status,
      summary: null,
      createdAt: now,
      updatedAt: now,
    };
    store.putTask(task);
    return task;
  }

  async requestChanges(cardId: string, body: string): Promise<Card> {
    const { store } = this;
    // Waits for an approval that is just being carried out, so a card is never both merged and sent back.
    return this.repo(this.card(cardId).companyId).lock(async () => store.tx(() => {
      const card = this.card(cardId);
      if (card.column !== "approval") throw new Refusal("You can ask for changes once the card is waiting for approval.");
      const message = newMessage({ companyId: card.companyId, cardId, from: "user", to: this.developerOf(card).id, kind: "handoff", body });
      store.putMessage(message);
      store.set(`note:${cardId}`, null);
      store.set(`conflicts:${cardId}`, null);
      sendBackForOwner(this, cardId, message.id);
      return this.refreshNeedsYou(cardId);
    }));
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
        // What was merged before stays, so then only the fix is cancelled.
        if (this.card(cardId).fixingDeploy) stopDeployFix(this, cardId);
        else store.updateCard(cardId, { column: "cancelled", merging: false });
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

  usagePause(): EngineStatus["usagePause"] {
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
        companies.filter((company) => company.decorating?.state === "queued").length,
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

  byRole(companyId: string, role: Role): Worker {
    const agent = this.store.agents(companyId).filter(isWorker).find((member) => member.role === role);
    if (!agent) throw new Error(`This company has no ${role}.`);
    return agent;
  }

  /** Whoever has a role now, or null. */
  hired(companyId: string, role: Role): Worker | null {
    return this.store.agents(companyId).filter(isWorker).find((member) => member.role === role && !member.away) ?? null;
  }

  /** What is new in a card compared with the default branch. */
  async changesOf(card: Card): Promise<{ base: string; head: string }> {
    const repo = this.repo(card.companyId);
    const head = await repo.tip(card.branch!);
    return { base: await repo.mergeBase(await repo.tip(this.company(card.companyId).defaultBranch), head), head };
  }

  /** Whether there is more to check than Markdown. */
  async changesCode(card: Card): Promise<boolean> {
    const { base, head } = await this.changesOf(card);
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
        return { reason: "question", text: question.body, messageId: question.id };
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
      const due = overBudget || pause ? null : chatDue(this, company);
      if (due !== null && due > now) wake.push(due);
      else if (due !== null) startChat(this, company);
      if (company.paused || overBudget || pause) continue;
      mayStart.add(company.id);
      if (!missing) this.startNextCard(company);
    }

    for (const company of store.companies()) this.startDeploy(company);
    startChecks(this, (companyId) => lacksFolders.has(companyId), () => this.turnsRunning() < maxConcurrentTurns);

    for (const job of store.jobs("queued").sort((a, b) => this.precedence(a) - this.precedence(b))) {
      const agent = this.whoCan(job);
      if (!agent) continue;
      // The agent's part is done and only the last step was cut short. Nothing holds that back.
      if (job.result) {
        this.begin(job);
        continue;
      }
      if (!mayStart.has(job.companyId) || this.turnsRunning() >= maxConcurrentTurns) continue;
      if (lacksFolders.has(job.companyId) && needsFolders(job)) continue;
      if (job.notBefore > now) {
        wake.push(job.notBefore);
        continue;
      }
      this.begin(agent.id === job.agentId ? job : this.handOver(job, agent));
    }

    // After the cards. One at a time, so designers don't take every place.
    for (const company of store.companies()) {
      if (pause || this.isBusy(DESIGNER) || this.turnsRunning() >= maxConcurrentTurns) break;
      const due = designerDue(this, company);
      if (due === null || this.isOverBudget(company)) continue;
      if (due > now) wake.push(due);
      else startDesigner(this, company);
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

  /** Nobody has started to build the card. */
  private isUnbuilt({ kind, cardId }: Job): boolean {
    return kind === "dev.work" && this.store.task(cardId)?.status === "todo";
  }

  /** Nobody has begun to make anything for the card, not even a mock-up. */
  private isUnbegun(job: Job): boolean {
    return this.isUnbuilt(job) || (job.kind === "uiux.mockup" && !this.store.session(job.agentId, this.sessionScope(job)));
  }

  /** What goes first: answers, then what has been started, so that cards get finished before new ones take the places. */
  private precedence(job: Job): number {
    if (job.kind === "answer") return 0;
    const isNew = this.isUnbegun(job) || (job.kind === "pm.review" && !this.store.session(job.agentId, this.sessionScope(job)));
    return isNew ? 2 : 1;
  }

  /** Who can begin a job now, or null. A card that nobody has started goes to whichever developer is free first. */
  private whoCan(job: Job): Agent | null {
    const isUnbuilt = this.isUnbuilt(job);
    if (this.isUnbegun(job) && this.inTheWay(this.card(job.cardId)).length) return null;
    if (!this.isBusy(job.agentId)) return this.store.agent(job.agentId);
    const developers = isUnbuilt ? this.developers(job.companyId) : [];
    // A card for the UI/UX Engineer stays with them.
    return (developers.some(({ id }) => id === job.agentId) && developers.find(({ id }) => !this.isBusy(id))) || null;
  }

  private handOver(job: Job, to: Agent): Job {
    const { store } = this;
    return store.tx(() => {
      this.assign(job.cardId, to, "todo");
      this.log({ ...job, agentId: to.id }, `${to.name} takes card ${this.card(job.cardId).number}, because ${store.agent(job.agentId)!.name} is still busy.`);
      return store.updateJob(job.id, { agentId: to.id });
    });
  }

  private broadcastStatus() {
    const status = this.status();
    const text = JSON.stringify(status);
    if (text === this.lastStatus) return;
    this.lastStatus = text;
    for (const listener of this.statusListeners) listener(status);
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
    if (!isWorker(agent)) throw new Error(`${agent.name} doesn't work here any more.`);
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
    const left = company.settings.dailyBudgetUsd - this.todayUsd(company.id);
    return this.runBounded(run, request, {
      access: limits.access,
      allowedDomains: company.settings.allowedDomains,
      readPaths: company.settings.readPaths,
      writePaths: company.settings.writePaths,
      localPorts: company.settings.localPorts ?? [],
      maxTurns: limits.maxTurns,
      maxBudgetUsd: Math.min(limits.maxUsd, Math.max(left, 0.25)),
    });
  }

  /** Runs one turn, and notes what it says about the plan and that it's alive. */
  async runBounded(run: Run, request: TurnRequest, bounds: TurnBounds): Promise<RunResult> {
    const { maxConcurrentTurns, turnMemoryGb } = this.settings();
    run.lastSign = Date.now();
    const turn = this.runner.run({
      ...request,
      ...bounds,
      concurrentTurns: maxConcurrentTurns,
      turnMemoryGb,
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

  /** Everybody keeps one session per card, except that a checker starts anew each time, so that nobody checks their own verdict. */
  private sessionScope(job: Job): string {
    return isCheck(job.kind) ? job.id : job.cardId;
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
    store.setActivity(agentId, { state: "waiting", detail: "Waiting for you", cardId: job.cardId, taskId: job.taskId });
  }

  // ---- Working folders

  cardPath(card: Card) {
    return join(this.repo(card.companyId).worktreeRoot, `card-${card.number}`);
  }
  /** Where a checker builds and runs the card. Only as long as they check it. */
  private checkPath(card: Card, role: Agent["role"]) {
    return `${this.cardPath(card)}-${role}`;
  }
  /** Runs inside the repository lock. */
  async removeCheckFolder(card: Card, { role }: Agent) {
    const path = this.checkPath(card, role);
    this.store.set(`ready:${path}`, null);
    await this.repo(card.companyId).removeWorktree(path);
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
    // Somebody may be working in this folder while a message is answered.
    if (job.kind === "answer") return { cwd: path, conflicts: [] };
    if (isCheck(job.kind)) {
      const folder = this.checkPath(card, store.agent(job.agentId)!.role);
      run.cwd = folder;
      await this.worktree(run, folder, null, card.branch!, [path, company.repoPath]);
      // What a turn that was cut off left there.
      if (!job.promptedSession) await repo.discardChanges(folder);
    }
    // Nothing has been built yet. A message to the developer may have made the branch long ago, from an older state.
    if (job.kind === "pm.review") await repo.restart(path, company.defaultBranch);
    // Nothing of a mock-up is kept. See finishJob for afterwards.
    if (job.kind === "uiux.mockup" && !job.promptedSession) await repo.discardChanges(path);
    // It may have waited since then, maybe for the very card it builds on.
    // And after a merge the branch may still be there, without what came later.
    if ((job.kind === "uiux.mockup" || job.kind === "dev.work" || job.data.deploy) && !job.promptedSession) await repo.catchUp(path, company.defaultBranch);
    if (job.data.mergeFrom) await repo.startMerge(path, company.defaultBranch);
    if (!job.promptedSession) await layOutPictures(this.home, run.cwd, this.mockupFor(job)?.pictures ?? []);
    return { cwd: run.cwd, conflicts: job.data.mergeFrom ? await repo.conflictedFiles(path) : [] };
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
    return job.kind === "uiux.mockup" || job.kind === "answer" ? null : this.card(job.cardId).mockup;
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
    // Tasks of old cards had their own.
    for (const { number, branch } of store.tasks(cardId)) if (branch) await remove(`${this.cardPath(card)}-task-${number}`, branch);
    if (!isOver) return complete;
    for (const role of Object.keys(CHECKS) as Checker[]) await remove(this.checkPath(card, role), null);
    if (this.stopped) return false;
    await remove(this.cardPath(card), card.branch);
    return complete;
  }

  // ---- Prompt material

  private async promptContext(job: Job, agent: Worker, cwd: string, conflicts: string[], signal: AbortSignal): Promise<PromptContext> {
    const { store } = this;
    const card = this.card(job.cardId);
    const since = job.data.since ?? null;
    return {
      job,
      agent,
      team: store.agents(job.companyId),
      company: this.company(job.companyId),
      card,
      task: store.task(card.id),
      verdicts: currentVerdicts(this, card.id),
      messages: store.cardMessages(card.id),
      mockup: this.mockupFor(job),
      repoInstructions: await this.repoInstructions(cwd),
      diff: isCheck(job.kind) ? await this.promptDiff(card, since) : null,
      onlyMerge: roundOf(this, card.id).onlyMerge,
      vulnerabilities: job.kind === "reviewer.review" ? await this.scanCard(card, since, signal) : null,
      passedCheck: passedCheck(this, card.id),
      open: job.kind === "pm.review" ? store.cards(card.companyId).filter((other) => other.id !== card.id && isInTheWay(other)) : [],
      conflicts,
    };
  }

  /** The whole card, or what its developer did since the commit that was checked before. */
  private async promptDiff(card: Card, since: string | null): Promise<string> {
    const repo = this.repo(card.companyId);
    const { base, head } = await this.changesOf(card);
    const { patch, truncated } = since ? await repo.mergeDiff(since, head, 60_000) : await repo.diff(base, head, 60_000);
    return truncated ? `${patch}\n[Cut here. Look at the files for the rest.]` : patch;
  }

  /** The known vulnerabilities that the card adds. Once it has been checked, only fixes to a lockfile are a reason to look again. */
  private async scanCard(card: Card, since: string | null, signal: AbortSignal): Promise<string | null> {
    const repo = this.repo(card.companyId);
    const { base, head } = await this.changesOf(card);
    if (since && !(await repo.filesByHand(since, head)).some(isLockfile)) return null;
    return scanDependencies(repo, base, head, join(this.home, "vulnerabilities"), signal);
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
