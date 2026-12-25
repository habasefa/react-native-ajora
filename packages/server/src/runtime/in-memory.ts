import {
  EventType,
  type BaseEvent,
  type Message,
  type RunStartedEvent,
} from "@ag-ui/client";
import { EMPTY, type Observable } from "rxjs";
import { awaitsClientTool, hasVisibleText } from "../conversation/answer";
import {
  buildModelContext,
  fromClient,
  reconstructCanonicalMessages,
  type ContextRun,
} from "../conversation/context";
import {
  assertNewImages,
  limitImages,
  type ImagePolicy,
} from "../conversation/images";
import {
  assertOpenInterrupts,
  interruptsOf,
  isCancelled,
} from "../conversation/interrupts";
import { isSuggestionOnlyRun } from "../conversation/suggestions";
import {
  AgentRunner,
  pageOfMessages,
  pageSize,
  UNTITLED,
  type AgentRunnerConnectRequest,
  type AgentRunnerGetHistoryRequest,
  type AgentRunnerGetHistoryResponse,
  type AgentRunnerRunRequest,
  type AgentRunnerStopRequest,
  type CallerRequest,
  type CreateThreadRequest,
  type ListThreadsRequest,
  type Thread,
  type ThreadPage,
  type UpdateThreadRequest,
} from "./agent-runner";
import {
  alreadyRunning,
  forbidden,
  invalid,
  RequestError,
  threadNotFound,
} from "./errors";
import { LiveRun, shuttingDownError } from "./live-run";
import { AJORA_CONTEXT, isServerAgent, isStateless } from "./server-agent";

interface StoredThread extends Thread {
  ownerId: string;
  /** Finished runs, in the order they ended. */
  runs: ContextRun[];
  /** The run that holds the thread. A stopped run lets go of it at once. */
  active?: LiveRun;
}

/**
 * Keeps chats in this process: for development and tests. They are lost on
 * restart, never evicted and not shared between processes.
 */
export class InMemoryAgentRunner extends AgentRunner {
  private readonly threads = new Map<string, StoredThread>();
  private readonly live = new Map<LiveRun, Promise<void>>();
  private stopping = false;

  constructor(
    private readonly options: {
      /** Required to accept images; see `ImagePolicy`. */
      images?: ImagePolicy;
    } = {},
  ) {
    super();
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async run(request: AgentRunnerRunRequest): Promise<Observable<BaseEvent>> {
    const { threadId, user, agent, input } = request;
    if (this.stopping) {
      throw new RequestError(503, "UNAVAILABLE", shuttingDownError().message);
    }
    const stateless = isStateless(input);
    if (!stateless) {
      assertNewImages(input.messages, user.id, this.options.images);
    }
    let thread = this.threadOf(request);
    // Nothing of a stateless run is kept, so it has no open questions.
    if (stateless) assertOpenInterrupts(input.resume, []);
    else {
      thread ??= this.addThread(request);
      if (thread.active) throw alreadyRunning();
      assertOpenInterrupts(input.resume, openInterrupts(thread));
      thread.updatedAt = new Date();
    }
    const run = new LiveRun(threadId, input.runId, user.id, stateless, agent);
    // A stateless run neither waits for the thread nor leaves anything in it.
    const home = stateless ? undefined : thread;
    if (home) home.active = run;
    this.live.set(run, this.execute(home, run, request));
    return run.forCaller();
  }

  /** Never rejects. */
  private async execute(
    thread: StoredThread | undefined,
    run: LiveRun,
    { user, agent, input, headers = {} }: AgentRunnerRunRequest,
  ): Promise<void> {
    const { threadId, runId, stateless } = run;
    const suggestionOnly = isSuggestionOnlyRun(stateless, input.tools);
    let failed = false;
    try {
      const incoming = fromClient(input.messages);
      const context = thread && buildModelContext(thread.runs, incoming);
      const known = context?.storedMessageIds;
      run.emit({
        type: EventType.RUN_STARTED,
        threadId,
        runId,
        // The messages that this run adds to the thread.
        input: {
          ...input,
          messages: incoming.filter(({ id }) => !known?.has(id)),
        },
      } as RunStartedEvent);

      const { signal } = run.abortController;
      if (isServerAgent(agent)) {
        const loadMessages = (): Promise<Message[]> =>
          Promise.resolve(reconstructCanonicalMessages(thread?.runs ?? []));
        agent.bindRun({
          signal,
          clientToolsOnly: suggestionOnly,
          context: new Map([
            [AJORA_CONTEXT, { user, threadId, runId, headers, loadMessages }],
          ]),
        });
      }
      const { messages } = limitImages(
        context?.messages ?? incoming,
        user.id,
        this.options.images,
        stateless ? 0 : undefined,
      );
      // `runAgent` takes its messages from the agent, not from its parameters.
      agent.setMessages(messages);
      await run.answerWith(input);
    } catch (error) {
      if (!run.abortController.signal.aborted) {
        console.error("[ajora] The agent failed:", error);
      }
      failed = true;
    }

    const { stopRequested, interruption } = run;
    if (interruption && !stopRequested) run.emit(shuttingDownError());
    const isEmpty =
      !hasVisibleText(run.events) &&
      !suggestionOnly &&
      !isCancelled(input.resume) &&
      run.interrupts.length === 0 &&
      !awaitsClientTool(run.events, input.tools);
    if (!stopRequested && (failed || isEmpty)) {
      run.fail("agent_error", "The agent could not finish its answer.");
    }
    if (!run.terminal) run.emit(run.finishedEvent());
    run.closeOpenEvents(stopRequested);
    if (thread) {
      thread.runs.push({ input, events: [...run.events, run.terminal!] });
      if (thread.active === run) thread.active = undefined;
    }
    run.settle();
    this.live.delete(run);
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async connect(
    request: AgentRunnerConnectRequest,
  ): Promise<Observable<BaseEvent>> {
    return this.threadOf(request)?.active?.events$() ?? EMPTY;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async getHistory(
    request: AgentRunnerGetHistoryRequest,
  ): Promise<AgentRunnerGetHistoryResponse> {
    const thread = this.threadOf(request);
    const messages = reconstructCanonicalMessages(thread?.runs ?? []);
    const page = pageOfMessages(messages, request);
    if (request.beforeMessageId || !thread || thread.active) return page;
    const interrupts = openInterrupts(thread);
    return interrupts.length > 0 ? { ...page, interrupts } : page;
  }

  isRunning({ threadId }: { threadId: string }): Promise<boolean> {
    return Promise.resolve(Boolean(this.threads.get(threadId)?.active));
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async stop(request: AgentRunnerStopRequest): Promise<boolean> {
    const thread = this.threadOf(request);
    if (!thread?.active) return false;
    thread.active.stopRequested = true;
    thread.active.abort();
    thread.active = undefined;
    return true;
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async listThreads({
    user,
    cursor,
    limit,
  }: ListThreadsRequest): Promise<ThreadPage> {
    const all = [...this.threads.values()]
      .filter(
        ({ ownerId, title, runs, active }) =>
          ownerId === user.id && (title !== UNTITLED || runs.length || active),
      )
      .sort(
        (a, b) =>
          b.updatedAt.getTime() - a.updatedAt.getTime() ||
          (a.id < b.id ? 1 : -1),
      );
    const [, time, id] = /^(\d+)\|(.+)$/s.exec(cursor ?? "") ?? [];
    if (cursor && !id) throw invalid(`'cursor' is not valid`);
    const rest = cursor
      ? all.filter(
          (thread) =>
            thread.updatedAt.getTime() < Number(time) ||
            (thread.updatedAt.getTime() === Number(time) && thread.id < id),
        )
      : all;
    const threads = rest.slice(0, pageSize(limit));
    const last = threads.at(-1);
    return {
      threads: threads.map(publicThread),
      nextCursor:
        last && rest.length > threads.length
          ? `${last.updatedAt.getTime()}|${last.id}`
          : null,
    };
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async createThread(request: CreateThreadRequest): Promise<Thread> {
    return publicThread(this.threadOf(request) ?? this.addThread(request));
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async getThread(request: CallerRequest): Promise<Thread> {
    return publicThread(this.existing(request));
  }

  // eslint-disable-next-line @typescript-eslint/require-await
  async updateThread(request: UpdateThreadRequest): Promise<Thread> {
    const thread = this.existing(request);
    thread.title = request.title ?? thread.title;
    Object.assign(thread.metadata, request.metadata);
    return publicThread(thread);
  }

  async deleteThread(request: CallerRequest): Promise<void> {
    this.existing(request);
    await this.stop(request);
    this.threads.delete(request.threadId);
  }

  override async shutdown(): Promise<void> {
    this.stopping = true;
    for (const run of this.live.keys()) run.interrupt("shutdown");
    await Promise.all(this.live.values());
  }

  private addThread({
    threadId,
    user,
    title = UNTITLED,
    metadata = {},
  }: CreateThreadRequest): StoredThread {
    const now = new Date();
    const thread: StoredThread = {
      id: threadId,
      ownerId: user.id,
      title,
      metadata: { ...metadata },
      createdAt: now,
      updatedAt: now,
      runs: [],
    };
    this.threads.set(threadId, thread);
    return thread;
  }

  private threadOf({
    threadId,
    user,
  }: CallerRequest): StoredThread | undefined {
    const thread = this.threads.get(threadId);
    if (thread && thread.ownerId !== user.id) throw forbidden();
    return thread;
  }

  private existing({ threadId, user }: CallerRequest): StoredThread {
    const thread = this.threads.get(threadId);
    if (thread?.ownerId !== user.id) throw threadNotFound();
    return thread;
  }
}

const openInterrupts = ({ runs }: StoredThread) =>
  interruptsOf(runs.at(-1)?.events.at(-1));

const publicThread = ({
  id,
  title,
  createdAt,
  updatedAt,
  metadata,
}: StoredThread): Thread => ({
  id,
  title,
  createdAt,
  updatedAt,
  metadata: { ...metadata },
});
