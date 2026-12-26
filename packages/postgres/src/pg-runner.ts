import { randomUUID } from "node:crypto";
import {
  EventType,
  type BaseEvent,
  type Message,
  type RunStartedEvent,
} from "@ag-ui/client";
import {
  AgentRunner,
  AJORA_CONTEXT,
  isServerAgent,
  isStateless,
  pageSize,
  RequestError,
  UNTITLED,
  type AgentRunnerConnectRequest,
  type AgentRunnerGetHistoryRequest,
  type AgentRunnerGetHistoryResponse,
  type AgentRunnerRunRequest,
  type AgentRunnerStopRequest,
  type AjoraRunContext,
  type CallerRequest,
  type CreateThreadRequest,
  type ListThreadsRequest,
  type Thread,
  type ThreadPage,
  type UpdateThreadRequest,
} from "@ajora/server";
import {
  alreadyRunning,
  appendRunEventsToContext,
  assertNewImages,
  assertOpenInterrupts,
  isCancelled,
  awaitsClientTool,
  buildModelContext,
  buildModelContextFromMessages,
  CONTEXT_VERSION,
  createPersistedContext,
  DEFAULT_CONTEXT_TOKEN_BUDGET,
  forbidden,
  fromClient,
  hasVisibleText,
  incompleteRunError,
  isSuggestionOnlyRun,
  limitImages,
  MAX_CONTEXT_RUNS,
  MIN_CONTEXT_TOKEN_BUDGET,
  producedOnlySuggestions,
  shuttingDownError,
  threadNotFound,
  type ModelContext,
} from "@ajora/server/runner";
import { Pool, type PoolClient } from "pg";
import { EMPTY, type Observable } from "rxjs";
import { ActiveRun } from "./active-run";
import { createDb, migrate, type Db } from "./db";
import { orTimeout, withDeadline } from "./deadline";
import { recoverRun } from "./event-log";
import { readMessages, syncMessages } from "./history";
import type { RunDecision, RunInfo } from "./hooks";
import {
  abandonRuns,
  assertThreadOwner,
  ensureThread,
  getLatestRunId,
  getOpenInterrupts,
  tryReleaseRun,
  getRunState,
  getThreadContext,
  getThreadRuns,
  getThreadTitle,
  isNextRun,
  requestStop,
  saveGeneratedTitle,
  storeRun,
  tryClaimRun,
  upsertThreadContext,
  type GeneratedTitle,
} from "./query";
import { followRemoteRun } from "./remote-run";
import { RunJournal } from "./run-journal";
import { RunLease } from "./run-lease";
import {
  createThread,
  deleteThread,
  findThread,
  listThreads,
  updateThread,
} from "./thread-queries";
import type { PostgresAgentRunnerOptions } from "./types";

/** Waits between attempts to save a finished run. */
const SAVE_RETRY_DELAYS_MS = [250, 1_000];
const SAVE_TIMEOUT_MS = 10_000;
/** The most a saved run's finish may wait for each thing done after it. */
const FINISH_EXTRAS_MS = 2_000;

// Docker kills a container 10 s after asking it to stop; these add up to 8.
const SHUTDOWN_RUNS_MS = 5_000;
const SHUTDOWN_RELEASE_MS = 1_000;
const SHUTDOWN_POOL_MS = 1_000;

interface TitleJob {
  ready: boolean;
  /** Never rejects; null when there is nothing to change. */
  result: Promise<GeneratedTitle | null>;
}

/** What is known about a run by the time it ends; it may end at any step. */
interface RunProgress {
  info: RunInfo;
  parentRunId: string | null;
  modelContext?: ModelContext;
  /** Set once `beforeRun` has let the run through. */
  admission?: Extract<RunDecision, { allowed: true }>;
  /** A step before the end threw. */
  failed: boolean;
  title?: TitleJob;
}

/**
 * Keeps threads and their runs in Postgres. Run `migrate()` before the first
 * use. Several processes may share the tables: a run can be stopped and joined
 * from any of them.
 */
export class PostgresAgentRunner extends AgentRunner {
  private readonly db: Db;
  private readonly ownsPool: boolean;
  private readonly tokenBudget: number;
  /**
   * The run to stop or join on each thread. It may already be a newer one than
   * the run being ended, so remove entries only through `forget`.
   */
  private readonly activeRuns = new Map<string, ActiveRun>();
  /** Runs this process has claimed or is streaming, until they are over. */
  private readonly liveRuns = new Set<ActiveRun>();
  /** Work to wait for before the pool closes. These never reject. */
  private readonly pending = new Set<Promise<unknown>>();
  private readonly journal: RunJournal;
  private readonly stoppingSignal = new AbortController();
  private stopping?: Promise<void>;

  constructor(private readonly options: PostgresAgentRunnerOptions) {
    super();
    const { contextTokenBudget = DEFAULT_CONTEXT_TOKEN_BUDGET } = options;
    if (!(contextTokenBudget >= MIN_CONTEXT_TOKEN_BUDGET)) {
      throw new Error(
        `contextTokenBudget must be at least ${MIN_CONTEXT_TOKEN_BUDGET}`,
      );
    }
    this.tokenBudget = contextTokenBudget;
    if (!options.pool && !options.connectionString) {
      throw new Error("PostgresAgentRunner needs a pool or a connectionString");
    }
    this.ownsPool = !options.pool;
    let pool = options.pool;
    if (!pool) {
      pool = new Pool({ connectionString: options.connectionString });
      // Without a listener, a dropped idle connection ends the process.
      pool.on("error", (error) => {
        console.error("[ajora] A database connection was lost:", error);
      });
    }
    this.db = createDb(pool, options.tablePrefix);
    this.journal = new RunJournal(this.db);
  }

  /** Creates or updates the tables. Safe to call on every start. */
  migrate(): Promise<void> {
    return migrate(this.db);
  }

  async run(request: AgentRunnerRunRequest): Promise<Observable<BaseEvent>> {
    const { threadId, user, agent, input } = request;
    const stateless = isStateless(input);
    this.assertAccepting();
    if (!stateless)
      assertNewImages(input.messages, user.id, this.options.images);

    if (stateless) {
      // Nothing of it is kept, so it has no open questions.
      assertOpenInterrupts(input.resume, []);
      await assertThreadOwner(this.db, threadId, user.id);
    } else {
      await ensureThread(this.db, threadId, user.id);
      await recoverRun(this.db, threadId, user.id);
      if (!(await tryClaimRun(this.db, threadId, input.runId))) {
        throw alreadyRunning();
      }
      if (input.resume?.length) {
        try {
          const open = await getOpenInterrupts(this.db, threadId, user.id);
          assertOpenInterrupts(input.resume, open);
        } catch (error) {
          await tryReleaseRun(this.db, threadId, input.runId);
          throw error;
        }
      }
    }

    // Nothing may be awaited between the claim and `track`: from here on, the
    // run always ends through `endRun`.
    const active = new ActiveRun(
      threadId,
      input.runId,
      user.id,
      stateless,
      agent,
    );
    if (!stateless) {
      active.lease = new RunLease(this.db, threadId, input.runId);
      active.lease.keepAlive();
      this.journal.follow(active);
    }
    this.remember(active);
    // Shutdown may have begun while this run was being claimed.
    if (this.stopping) active.interrupt("shutdown");
    void this.track(this.execute(active, request));
    return active.forCaller();
  }

  /** Never rejects. */
  private async execute(
    active: ActiveRun,
    request: AgentRunnerRunRequest,
  ): Promise<void> {
    const { user, input, headers = {}, agentId } = request;
    const { threadId, runId, stateless } = active;
    const progress: RunProgress = {
      info: {
        threadId,
        runId,
        user,
        agentId,
        stateless,
        suggestionOnly: isSuggestionOnlyRun(stateless, input.tools),
        imageCount: 0,
        headers,
        input,
      },
      parentRunId: null,
      failed: false,
    };
    try {
      await this.answer(active, request, progress);
    } catch (error) {
      if (!active.abortController.signal.aborted) {
        console.error("[ajora] The run failed:", error);
      }
      progress.failed = true;
    }
    try {
      await this.finishRun(active, progress);
    } catch (error) {
      console.error("[ajora] Error while ending a run:", error);
    }
    // Whatever failed above, the client gets a terminal event and the thread
    // is freed, or its lease left to expire.
    await active.lease?.releaseAtEnd();
    active.settle();
    this.forget(active);
  }

  private async answer(
    active: ActiveRun,
    { agent, input, user, headers = {} }: AgentRunnerRunRequest,
    progress: RunProgress,
  ): Promise<void> {
    const { info } = progress;
    const { threadId, runId, stateless } = active;
    // The client accepts nothing before RUN_STARTED. It lists the messages
    // that this run adds to the thread, once those are known.
    const started = (messages: Message[]) =>
      active.emit({
        type: EventType.RUN_STARTED,
        threadId,
        runId,
        input: { ...input, messages },
      } as RunStartedEvent);

    let messages = fromClient(input.messages);
    if (stateless) {
      started(messages);
    } else {
      try {
        progress.parentRunId = await getLatestRunId(this.db, threadId);
        progress.modelContext = await this.loadModelContext(
          threadId,
          user.id,
          progress.parentRunId,
          input.messages,
        );
      } finally {
        const known = progress.modelContext?.storedMessageIds;
        started(messages.filter(({ id }) => !known?.has(id)));
      }
      messages = progress.modelContext.messages;
    }

    const limited = limitImages(
      messages,
      user.id,
      this.options.images,
      stateless ? 0 : undefined,
    );
    info.imageCount = limited.imageCount;

    const loadMessages = async () => {
      if (stateless) return [];
      await syncMessages(this.db, threadId, user.id);
      return readMessages(this.db, threadId);
    };
    const runContext: AjoraRunContext = {
      user,
      threadId,
      runId,
      headers,
      loadMessages,
    };
    const context = new Map<string, unknown>([[AJORA_CONTEXT, runContext]]);

    const { beforeRun } = this.options.hooks ?? {};
    const decision: RunDecision = beforeRun
      ? await beforeRun(info, context)
      : { allowed: true };
    if (!decision.allowed) {
      for (const event of decision.events) active.emit(event);
      return;
    }
    progress.admission = decision;
    const { signal } = active.abortController;
    if (signal.aborted) return;

    if (!stateless) progress.title = this.startTitle(info);
    const prepared = await this.prepareMessages(limited.messages, info);
    if (isServerAgent(agent)) {
      agent.bindRun({ signal, clientToolsOnly: info.suggestionOnly, context });
    }
    // `runAgent` takes its messages from the agent, not from its parameters.
    agent.setMessages(prepared);

    await active.answerWith(input);
  }

  private async loadModelContext(
    threadId: string,
    userId: string,
    parentRunId: string | null,
    requestMessages: Message[],
  ): Promise<ModelContext> {
    const options = { tokenBudget: this.tokenBudget };
    const stored = await getThreadContext(this.db, threadId, userId);
    if (
      stored &&
      parentRunId &&
      stored.through_run_id === parentRunId &&
      stored.context_version === CONTEXT_VERSION &&
      stored.token_budget >= this.tokenBudget
    ) {
      return buildModelContextFromMessages(
        stored.messages,
        requestMessages,
        options,
      );
    }
    const runs = await getThreadRuns(
      this.db,
      threadId,
      userId,
      MAX_CONTEXT_RUNS,
    );
    return buildModelContext(runs, requestMessages, options);
  }

  private async finishRun(
    active: ActiveRun,
    progress: RunProgress,
  ): Promise<void> {
    const { info, admission, failed } = progress;
    const { stopRequested } = active;
    const interruption = stopRequested ? undefined : active.interruption;
    const hasText = hasVisibleText(active.events);
    let completed = Boolean(
      admission && !failed && !stopRequested && !interruption,
    );

    if (interruption) {
      active.emit(
        interruption === "shutdown"
          ? shuttingDownError()
          : incompleteRunError(),
      );
    } else if (!stopRequested && !active.terminal) {
      // Only an app that asked for suggestions can do without an answer.
      const isEmpty =
        completed &&
        !hasText &&
        !info.suggestionOnly &&
        !isCancelled(info.input.resume) &&
        active.interrupts.length === 0 &&
        !awaitsClientTool(active.events, info.input.tools);
      // A fallback message is no answer: hooks must not announce or bill it.
      if (isEmpty) completed = false;
      if (failed || isEmpty) this.reportFailure(active, progress, hasText);
      else active.emit(active.finishedEvent());
    }
    active.closeOpenEvents(stopRequested);

    let saved = true;
    if (!active.stateless) {
      saved = await this.saveRun(active, progress, completed);
      if (saved) {
        await withDeadline(
          this.saveModelContext(active, progress),
          FINISH_EXTRAS_MS,
        );
      }
      if (!saved && completed) {
        active.terminal = incompleteRunError("The answer could not be saved.");
      }
      await active.lease?.releaseAtEnd();
    }

    const savedTitle =
      progress.title && saved && !failed && !interruption
        ? this.track(this.saveTitle(active.threadId, progress.title.result))
        : undefined;

    const finish = admission?.finish;
    if (finish) {
      const outcome = {
        succeeded:
          saved && completed && active.terminal?.type !== EventType.RUN_ERROR,
        hasText,
        onlySuggestions:
          info.suggestionOnly && producedOnlySuggestions(active.events),
        events: active.events,
      };
      const settled = Promise.resolve()
        .then(() => finish(outcome))
        .catch((error: unknown) => {
          console.error("[ajora] The finish hook failed:", error);
        });
      const events = await withDeadline(this.track(settled), FINISH_EXTRAS_MS);
      for (const event of events ?? []) active.emit(event);
    }

    // A title still being written is saved in the background instead.
    if (savedTitle && progress.title?.ready) {
      const events = await withDeadline(savedTitle, FINISH_EXTRAS_MS);
      for (const event of events ?? []) active.emit(event);
    }
  }

  private reportFailure(
    active: ActiveRun,
    { admission, info }: RunProgress,
    hasText: boolean,
  ): void {
    // Nobody reads the text of a run for suggestions.
    const isRead = !info.suggestionOnly;
    const fallback =
      admission && isRead && !hasText
        ? this.options.fallbackMessage?.(info)
        : undefined;
    if (fallback) {
      const messageId = randomUUID();
      const text = [
        { type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" },
        {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId,
          delta: fallback,
        },
        { type: EventType.TEXT_MESSAGE_END, messageId },
        active.finishedEvent(),
      ];
      for (const event of text) active.emit(event as BaseEvent);
      return;
    }
    // The cause is in the log. It may name providers, hosts or keys, which
    // are not for the user.
    if (admission) {
      active.fail("agent_error", "The agent could not finish its answer.");
    } else {
      active.fail(
        "service_unavailable",
        "This is temporarily unavailable. Please try again.",
      );
    }
  }

  /**
   * Stores the run, retrying briefly. False when it could not be saved or its
   * thread was deleted.
   */
  private async saveRun(
    active: ActiveRun,
    { info, parentRunId, title }: RunProgress,
    completed: boolean,
  ): Promise<boolean> {
    const { threadId, runId, userId } = active;
    const events = [...active.events, active.terminal!];
    const { onSave } = this.options.hooks ?? {};
    const save = async () => {
      let withinSave: ((client: PoolClient) => Promise<void>) | undefined;
      if (completed && onSave) {
        const generated = title?.ready ? await title.result : null;
        const name =
          generated?.title ?? (await getThreadTitle(this.db, threadId));
        withinSave = (client) =>
          onSave(client, { ...info, title: name, events });
      }
      return storeRun(
        this.db,
        { threadId, runId, userId, parentRunId, events, input: info.input },
        withinSave,
      );
    };

    for (let attempt = 0; ; attempt += 1) {
      try {
        return await orTimeout(save(), SAVE_TIMEOUT_MS);
      } catch (error) {
        // run_id is unique, so on a retry this means that an earlier attempt
        // was stored although its reply was lost.
        const duplicate = (error as { code?: string })?.code === "23505";
        if (duplicate && attempt > 0) return true;
        console.error("[ajora] Failed to save run:", error);
        // Shutdown forgets a run that it could not wait for.
        const givenUp = !this.liveRuns.has(active);
        if (duplicate || givenUp || attempt >= SAVE_RETRY_DELAYS_MS.length) {
          return false;
        }
        await new Promise((resolve) =>
          setTimeout(resolve, SAVE_RETRY_DELAYS_MS[attempt]),
        );
      }
    }
  }

  /** The runs are the record; this shortened copy is rebuilt when missing. */
  private async saveModelContext(
    active: ActiveRun,
    { modelContext, parentRunId }: RunProgress,
  ): Promise<void> {
    if (!modelContext) return;
    const { threadId, runId } = active;
    try {
      if (!(await isNextRun(this.db, threadId, runId, parentRunId))) return;
      const context = appendRunEventsToContext(
        modelContext.messages,
        active.terminal ? [...active.events, active.terminal] : active.events,
        { tokenBudget: this.tokenBudget },
      );
      await upsertThreadContext(
        this.db,
        active.threadId,
        active.userId,
        active.runId,
        createPersistedContext(context),
        context.stats,
      );
    } catch (error) {
      console.error("[ajora] Failed to save the thread context:", error);
    }
  }

  /** Needs only the first question, so it runs beside the answer. */
  private startTitle(info: RunInfo): TitleJob | undefined {
    const { generateTitle } = this.options;
    const question = info.input.messages.find(({ role }) => role === "user");
    if (!generateTitle || !question) return undefined;
    const generate = async () => {
      try {
        const current = await getThreadTitle(this.db, info.threadId);
        return current === UNTITLED
          ? await generateTitle(question, info)
          : null;
      } catch (error) {
        console.error("[ajora] Could not generate a title:", error);
        return null;
      }
    };
    const job: TitleJob = {
      ready: false,
      result: generate().finally(() => {
        job.ready = true;
      }),
    };
    return job;
  }

  /** Stores a generated title and returns the events that announce it. */
  private async saveTitle(
    threadId: string,
    result: TitleJob["result"],
  ): Promise<BaseEvent[]> {
    const generated = await result;
    if (!generated?.title) return [];
    try {
      if (!(await saveGeneratedTitle(this.db, threadId, generated))) return [];
    } catch (error) {
      console.error("[ajora] Could not save the title:", error);
      return [];
    }
    const { title, metadata } = generated;
    const custom = (name: string, value: unknown) =>
      ({ type: EventType.CUSTOM, name, value }) as BaseEvent;
    return [
      custom("THREAD_TITLE_START", {}),
      custom("THREAD_TITLE_CONTENT", { title }),
      custom("THREAD_TITLE_END", { ...metadata, title }),
    ];
  }

  private prepareMessages(
    messages: Message[],
    { user, headers }: Pick<RunInfo, "user" | "headers">,
  ): Promise<Message[]> {
    const { prepareMessages } = this.options.hooks ?? {};
    return prepareMessages
      ? prepareMessages(messages, { user, headers })
      : Promise.resolve(messages);
  }

  async connect({
    threadId,
    user,
  }: AgentRunnerConnectRequest): Promise<Observable<BaseEvent>> {
    await assertThreadOwner(this.db, threadId, user.id);
    const active = this.activeRuns.get(threadId);
    if (active && !active.stateless) {
      if (active.userId !== user.id) throw forbidden();
      return active.events$();
    }
    const { isRunning, currentRunId } = await getRunState(this.db, threadId);
    if (!isRunning || !currentRunId) return EMPTY;
    const { signal } = this.stoppingSignal;
    return followRemoteRun(this.db, threadId, currentRunId, signal);
  }

  async getHistory({
    threadId,
    user,
    headers = {},
    beforeMessageId,
    limit,
  }: AgentRunnerGetHistoryRequest): Promise<AgentRunnerGetHistoryResponse> {
    await assertThreadOwner(this.db, threadId, user.id);
    const { isRunning } = await recoverRun(this.db, threadId, user.id);
    await syncMessages(this.db, threadId, user.id);
    const size = pageSize(limit);
    // One more than asked for tells whether there are more.
    const [found, interrupts] = await Promise.all([
      readMessages(this.db, threadId, {
        before: beforeMessageId,
        limit: size + 1,
      }),
      beforeMessageId || isRunning
        ? []
        : getOpenInterrupts(this.db, threadId, user.id),
    ]);
    const page = found.slice(-size);
    return {
      messages: await this.prepareMessages(page, { user, headers }),
      hasMore: found.length > size,
      oldestMessageId: page[0]?.id ?? null,
      ...(interrupts.length > 0 ? { interrupts } : {}),
    };
  }

  async isRunning({ threadId }: { threadId: string }): Promise<boolean> {
    return (await getRunState(this.db, threadId)).isRunning;
  }

  async stop({ threadId, user }: AgentRunnerStopRequest): Promise<boolean> {
    await assertThreadOwner(this.db, threadId, user.id);
    const active = this.activeRuns.get(threadId);
    // Stateless threads have no row, so check who started the run.
    if (active && active.userId !== user.id) throw forbidden();
    if (active?.stateless) {
      active.stopRequested = true;
      active.abort();
      return true;
    }
    const stopped = await requestStop(this.db, threadId);
    // Another process finds the request in the database.
    if (active && active.runId === stopped) {
      active.stopRequested = true;
      active.abort();
    }
    return stopped !== null;
  }

  listThreads(request: ListThreadsRequest): Promise<ThreadPage> {
    return listThreads(this.db, request, pageSize(request.limit));
  }

  createThread(request: CreateThreadRequest): Promise<Thread> {
    return createThread(this.db, request);
  }

  async getThread({ threadId, user }: CallerRequest): Promise<Thread> {
    const thread = await findThread(this.db, threadId, user.id);
    if (!thread) throw threadNotFound();
    return thread;
  }

  updateThread(request: UpdateThreadRequest): Promise<Thread> {
    return updateThread(this.db, request);
  }

  async deleteThread(request: CallerRequest): Promise<void> {
    await this.getThread(request);
    await this.stop(request);
    await deleteThread(this.db, request.threadId, request.user.id);
  }

  /**
   * Ends every live run, saving what it said, then closes the pool if this
   * runner opened it. Bounded: a run that cannot be saved in time is cut off,
   * but its thread is freed.
   */
  override shutdown(): Promise<void> {
    this.stopping ??= this.shutDown();
    return this.stopping;
  }

  private async shutDown(): Promise<void> {
    this.stoppingSignal.abort();
    for (const active of this.liveRuns) active.interrupt("shutdown");
    await withDeadline(this.whenIdle(), SHUTDOWN_RUNS_MS);

    const cutOff = [...this.liveRuns];
    if (cutOff.length > 0) {
      const claimed = cutOff.filter((active) => active.lease);
      for (const { lease } of claimed) lease!.letGo();
      await withDeadline(
        abandonRuns(
          this.db,
          claimed.map((active) => active.runId),
        ),
        SHUTDOWN_RELEASE_MS,
      ).catch((error) => {
        console.error("[ajora] Could not free runs at shutdown:", error);
      });
      for (const active of cutOff) {
        active.terminal = shuttingDownError();
        active.settle();
        this.forget(active);
      }
    }

    await withDeadline(this.journal.flush(), SHUTDOWN_RELEASE_MS);
    if (this.ownsPool) await withDeadline(this.db.pool.end(), SHUTDOWN_POOL_MS);
  }

  private async whenIdle(): Promise<void> {
    while (this.pending.size > 0) await Promise.all(this.pending);
  }

  private assertAccepting(): void {
    if (!this.stopping) return;
    throw new RequestError(503, "UNAVAILABLE", shuttingDownError().message);
  }

  /** `work` must never reject. */
  private track<T>(work: Promise<T>): Promise<T> {
    this.pending.add(work);
    void work.finally(() => this.pending.delete(work));
    return work;
  }

  private remember(active: ActiveRun): void {
    this.liveRuns.add(active);
    // A stateless run must not hide an answer being streamed on the thread.
    if (active.stateless && this.activeRuns.has(active.threadId)) return;
    this.activeRuns.set(active.threadId, active);
  }

  private forget(active: ActiveRun): void {
    this.liveRuns.delete(active);
    if (this.activeRuns.get(active.threadId) === active) {
      this.activeRuns.delete(active.threadId);
    }
  }
}
