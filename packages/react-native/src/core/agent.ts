import {
  HttpAgent,
  PROTOCOL_VERSION,
  readMessages,
  type Interrupt,
  openStream,
  resumableEvents,
  streamEvents,
  type AgentSubscriber,
  type BaseEvent,
  type HttpAgentConfig,
  type Message,
  type RunAgentInput,
  type RunAgentParameters,
  type RunAgentResult,
} from "../ag-ui";
import { Subject, type Observable } from "rxjs";
import { AjoraRuntimeTransport } from "./types";
import { AjoraError, logger, randomUUID } from "../shared";
import { mergeHistory } from "./utils/merge-history";
import { requestJson } from "./utils/request";

export interface ProxiedAjoraRuntimeAgentConfig extends Omit<
  HttpAgentConfig,
  "url"
> {
  runtimeUrl?: string;
  transport?: AjoraRuntimeTransport;
}

export interface FetchHistoryRequest {
  threadId: string;
  /** Cursor: return messages that appear BEFORE this message id. */
  beforeMessageId?: string;
  /** Page size (default 50, server clamps to [1, 200]). */
  limit?: number;
  /** Optional signal to abort the request (e.g. on thread switch). */
  signal?: AbortSignal;
}

export interface FetchHistoryResponse {
  /** Messages ordered oldest → newest. */
  messages: Message[];
  /** Whether more messages exist before `oldestMessageId`. */
  hasMore: boolean;
  /** Cursor to pass as `beforeMessageId` for the next "load earlier" page. */
  oldestMessageId: string | null;
  /** What the agent waits for, e.g. an approval, if its last run ended so. */
  interrupts?: Interrupt[];
}

// ============================================================================
// Thread management types
// ============================================================================

export interface ThreadRecord {
  id: string;
  title: string;
  resource_id: string;
  created_at: string;
  updated_at: string;
}

export interface CreateThreadRequest {
  title?: string;
  subject?: string;
  userId?: string | number;
  id?: string;
  modelId?: string;
  agentId?: string;
  signal?: AbortSignal;
}

export interface ListThreadsRequest {
  resourceId: string;
  cursor?: string;
  limit?: number;
  signal?: AbortSignal;
}

export interface ListThreadsResponse {
  threads: ThreadRecord[];
  nextCursor: string | null;
  hasMore: boolean;
}

/** For requests that only read. */
const READ_RETRIES = { maxRetries: 2 };
/**
 * Stopping twice does no harm, and a user often stops because nothing arrives.
 * Without another attempt the agent would go on after the connection is back.
 */
const STOP_RETRIES = { maxRetries: 20 };

export class ProxiedAjoraRuntimeAgent extends HttpAgent {
  runtimeUrl?: string;
  private transport: AjoraRuntimeTransport;
  private singleEndpointUrl?: string;
  /** A stop that has not reached the server yet. */
  private pendingStop?: AbortController;
  private _isReconnecting = false;
  private reconnectingListeners = new Set<() => void>();
  private retryNow = new Subject<void>();

  constructor(config: ProxiedAjoraRuntimeAgentConfig) {
    const normalizedRuntimeUrl = config.runtimeUrl
      ? config.runtimeUrl.replace(/\/$/, "")
      : undefined;
    const transport = config.transport ?? "rest";
    const runUrl =
      transport === "single"
        ? (normalizedRuntimeUrl ?? config.runtimeUrl ?? "")
        : `${normalizedRuntimeUrl ?? config.runtimeUrl}/agent/${encodeURIComponent(config.agentId ?? "")}/run`;

    if (!runUrl) {
      throw new Error(
        "ProxiedAjoraRuntimeAgent requires a runtimeUrl when transport is set to 'single'.",
      );
    }

    super({
      ...config,
      url: runUrl,
    });
    this.runtimeUrl = normalizedRuntimeUrl ?? config.runtimeUrl;
    this.transport = transport;
    if (this.transport === "single") {
      this.singleEndpointUrl = this.runtimeUrl;
    }
  }

  async abortRun(): Promise<boolean> {
    // Cancel the local in-flight stream first, so the UI unblocks
    // immediately regardless of whether — or when — the server honours the
    // stop. Without this, "stop" depended entirely on the backend killing
    // the run and the RUN_FINISHED event arriving; a slow/lost stop left
    // the chat wedged in "processing". Mirrors the connectAgent-timeout
    // pattern: the next runAgent/connectAgent creates a fresh
    // AbortController, so aborting here can't poison later runs.
    this.abortController.abort();
    this.isRunning = false;

    const { agentId, threadId } = this;
    const url =
      this.transport === "single"
        ? this.singleEndpointUrl
        : this.runtimeUrl &&
          `${this.runtimeUrl}/agent/${encodeURIComponent(agentId ?? "")}/stop/${encodeURIComponent(threadId)}`;
    if (!agentId || !threadId || !url) return false;

    const body = { method: "agent/stop", params: { agentId, threadId } };
    this.pendingStop?.abort();
    const pendingStop = new AbortController();
    this.pendingStop = pendingStop;
    try {
      await requestJson(
        url,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", ...this.headers },
          ...(this.transport === "single"
            ? { body: JSON.stringify(body) }
            : {}),
          signal: pendingStop.signal,
        },
        STOP_RETRIES,
      );
      return true;
    } catch (error) {
      if (!pendingStop.signal.aborted) {
        logger.warn("The server could not be told to stop the answer", error);
      }
      return false;
    }
  }

  connect(input: RunAgentInput): Observable<BaseEvent> {
    return this.resumable(input, "connect");
  }

  public run(input: RunAgentInput): Observable<BaseEvent> {
    // It is for the answer before this one, and would stop this one instead.
    this.pendingStop?.abort();
    const { isEphemeral, stateless } = (input.forwardedProps ?? {}) as Record<
      string,
      unknown
    >;
    if (isEphemeral || stateless) {
      // The server ends such a run with its connection.
      const { signal } = this.abortController;
      return streamEvents(...this.request(input, "run"), signal, {
        isRun: true,
      });
    }
    return this.resumable(input, "run");
  }

  /**
   * How long `agent/connect` may take to deliver its first event. A server that
   * accepts the connection but never sends one (a common dev-server bug for
   * empty threads) would otherwise keep `isRunning` true and lock the chat input
   * in "processing" mode.
   *
   * A live answer can take minutes, so there is no limit after that. A dead
   * connection shows by the missing heartbeats of the server.
   */
  private static readonly CONNECT_TIMEOUT_MS = 15_000;

  public async connectAgent(
    parameters?: RunAgentParameters & { abortController?: AbortController },
    subscriber?: AgentSubscriber,
  ): Promise<RunAgentResult> {
    // `HttpAgent` only does this in `runAgent`. Without it, connecting after a
    // stop reuses the aborted controller and fails at once.
    const controller = parameters?.abortController ?? new AbortController();
    this.abortController = controller;
    const runId = parameters?.runId || randomUUID();

    let timeoutId: ReturnType<typeof setTimeout> | undefined;
    const firstEvent = this.subscribe({
      onEvent: ({ input }) => {
        if (input.runId === runId) clearTimeout(timeoutId);
      },
    });
    try {
      return await Promise.race([
        super.connectAgent({ ...parameters, runId }, subscriber),
        new Promise<RunAgentResult>((_, reject) => {
          timeoutId = setTimeout(() => {
            controller.abort();
            // The pipeline's `finalize` would normally clear this, but if
            // the pipe is wedged we surface the agent as ready anyway.
            if (this.abortController === controller) {
              this.isRunning = false;
            }
            reject(
              new AjoraError(
                `connectAgent received no event within ${ProxiedAjoraRuntimeAgent.CONNECT_TIMEOUT_MS}ms ` +
                  `(server may be holding the SSE stream open without sending anything)`,
                { kind: "timeout" },
              ),
            );
          }, ProxiedAjoraRuntimeAgent.CONNECT_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timeoutId);
      firstEvent.unsubscribe();
    }
  }

  /** Whether the connection of the current run broke and is being repaired. */
  get isReconnecting(): boolean {
    return this._isReconnecting;
  }

  /** Calls `listener` whenever `isReconnecting` changes. */
  onReconnectingChange(listener: () => void): () => void {
    this.reconnectingListeners.add(listener);
    return () => void this.reconnectingListeners.delete(listener);
  }

  /**
   * Get the connection of the current run going again, e.g. because the app is
   * back on the screen: skips the pause before the next attempt, or checks a
   * connection that seems fine.
   */
  reconnectNow(): void {
    this.retryNow.next();
  }

  /** The stream of a route, repaired when its connection breaks. */
  private resumable(
    input: RunAgentInput,
    route: "run" | "connect",
  ): Observable<BaseEvent> {
    const { threadId } = input;
    // The agent has another controller once its next run starts.
    const { signal: stopSignal } = this.abortController;
    const isRun = route === "run";
    return resumableEvents({
      events: openStream(...this.request(input, route), stopSignal, {
        isRun,
        checkNow: this.retryNow,
      }),
      threadId,
      runId: isRun ? input.runId : undefined,
      signal: stopSignal,
      retryNow: this.retryNow,
      rejoin: () =>
        openStream(...this.request(input, "connect"), stopSignal, {
          isRun: false,
          checkNow: this.retryNow,
        }),
      onReconnecting: (isReconnecting) => {
        if (this._isReconnecting === isReconnecting) return;
        this._isReconnecting = isReconnecting;
        this.reconnectingListeners.forEach((listener) => listener());
      },
      loadAnswer: async (received, signal) => {
        const { messages, interrupts } = await this.fetchHistory({
          threadId,
          signal,
        });
        const answer = messages
          .filter(({ role }) => role !== "reasoning")
          .at(-1);
        const isNew =
          answer?.role === "assistant" &&
          !input.messages.some(({ id }) => id === answer.id);
        if (!isNew) return null;
        const complete = this.messages.filter(({ id }) => !received.has(id));
        return { messages: mergeHistory(complete, messages), interrupts };
      },
    });
  }

  /** With the headers of this moment: a sign-in can be renewed meanwhile. */
  private request(
    input: RunAgentInput,
    route: "run" | "connect",
  ): [url: string, init: RequestInit] {
    const agentId = this.agentId!;
    if (this.transport === "single") {
      if (!this.singleEndpointUrl) {
        throw new AjoraError("Single endpoint transport requires a runtimeUrl", {
          kind: "configuration",
        });
      }
      return [
        this.singleEndpointUrl,
        this.createSingleRouteRequestInit(input, `agent/${route}`, { agentId }),
      ];
    }
    const url =
      route === "run"
        ? this.url
        : `${this.runtimeUrl}/agent/${encodeURIComponent(agentId)}/connect`;
    return [url, this.requestInit(input)];
  }

  /**
   * One update for events that arrive together, e.g. an answer that is sent
   * again after a reconnect, instead of one for each of its tokens.
   */
  protected override apply(
    ...[input, events, subscribers, options]: Parameters<HttpAgent["apply"]>
  ): ReturnType<HttpAgent["apply"]> {
    const merged = { coalesce: true, ...options };
    return super.apply(input, events, subscribers, merged);
  }

  /**
   * Fetch persisted messages for a thread from the runtime's history endpoint.
   *
   * Unlike `connect()`/`run()`, this is a plain JSON POST (not SSE) and does
   * not feed events into the agent's internal `apply` pipeline. The caller
   * (typically `AjoraCore.loadHistory`) decides how to merge the returned
   * messages into the in-memory `messages` array.
   *
   * Rejects with an `AjoraError`, whose `kind` tells an expired session from a
   * lost connection. Temporary failures are retried first.
   */
  async fetchHistory(
    request: FetchHistoryRequest,
  ): Promise<FetchHistoryResponse> {
    if (!this.agentId) {
      throw new AjoraError("ProxiedAjoraRuntimeAgent requires agentId to fetch history", { kind: "configuration" });
    }

    const headers = new Headers({
      ...(this.headers ?? {}),
      "Content-Type": "application/json",
      Accept: "application/json",
    });

    let url: string;
    let body: string;
    if (this.transport === "single") {
      if (!this.singleEndpointUrl) {
        throw new AjoraError("Single endpoint transport requires a runtimeUrl", { kind: "configuration" });
      }
      url = this.singleEndpointUrl;
      body = JSON.stringify({
        method: "agent/history",
        params: { agentId: this.agentId },
        body: {
          protocolVersion: PROTOCOL_VERSION,
          threadId: request.threadId,
          beforeMessageId: request.beforeMessageId,
          limit: request.limit,
        },
      });
    } else {
      if (!this.runtimeUrl) {
        throw new AjoraError("REST transport requires a runtimeUrl", { kind: "configuration" });
      }
      url = `${this.runtimeUrl}/agent/${encodeURIComponent(this.agentId)}/history`;
      body = JSON.stringify({
        protocolVersion: PROTOCOL_VERSION,
        threadId: request.threadId,
        beforeMessageId: request.beforeMessageId,
        limit: request.limit,
      });
    }

    const payload = await requestJson<Partial<FetchHistoryResponse> | null>(
      url,
      { method: "POST", headers, body, signal: request.signal },
      READ_RETRIES,
    );
    if (
      !payload ||
      !Array.isArray(payload.messages) ||
      typeof payload.hasMore !== "boolean"
    ) {
      throw new AjoraError("History response was malformed", {
        kind: "protocol",
        details: payload,
      });
    }
    return {
      messages: readMessages(payload.messages),
      hasMore: payload.hasMore,
      oldestMessageId: payload.oldestMessageId ?? null,
      interrupts: payload.interrupts,
    };
  }

  /** The same for both transports: threads have plain REST routes. */
  private get threadsUrl(): string {
    if (!this.runtimeUrl) {
      throw new AjoraError("No runtimeUrl configured for thread management", { kind: "configuration" });
    }
    return `${this.runtimeUrl}/threads`;
  }

  /**
   * Create a new thread on the server.
   */
  async createThread(
    request: CreateThreadRequest,
  ): Promise<ThreadRecord> {
    const headers = new Headers({
      ...(this.headers ?? {}),
      "Content-Type": "application/json",
      Accept: "application/json",
    });

    const { signal, ...body } = request;
    // Not retried: the thread may exist although the answer got lost.
    return requestJson<ThreadRecord>(this.threadsUrl, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal,
    });
  }

  /**
   * List threads for a given resource (user).
   */
  async listThreads(
    request: ListThreadsRequest,
  ): Promise<ListThreadsResponse> {
    const headers = new Headers({
      ...(this.headers ?? {}),
      Accept: "application/json",
    });

    const params = new URLSearchParams();
    params.set("resourceId", request.resourceId);
    if (request.cursor) params.set("cursor", request.cursor);
    if (request.limit != null) params.set("limit", String(request.limit));

    const payload = await requestJson<Partial<ListThreadsResponse>>(
      `${this.threadsUrl}?${params.toString()}`,
      { method: "GET", headers, signal: request.signal },
      READ_RETRIES,
    );
    return {
      threads: payload.threads ?? [],
      nextCursor: payload.nextCursor ?? null,
      hasMore: payload.hasMore ?? false,
    };
  }

  public override clone(): ProxiedAjoraRuntimeAgent {
    const cloned = super.clone() as ProxiedAjoraRuntimeAgent;
    cloned.runtimeUrl = this.runtimeUrl;
    cloned.transport = this.transport;
    cloned.singleEndpointUrl = this.singleEndpointUrl;
    // `HttpAgent.clone` does not run the constructor.
    cloned.pendingStop = undefined;
    cloned._isReconnecting = false;
    cloned.reconnectingListeners = new Set();
    cloned.retryNow = new Subject();
    return cloned;
  }

  private createSingleRouteRequestInit(
    input: RunAgentInput,
    method: string,
    params?: Record<string, string>,
  ): RequestInit {
    if (!this.agentId) {
      throw new Error(
        "ProxiedAjoraRuntimeAgent requires agentId to make runtime requests",
      );
    }

    const baseInit = super.requestInit(input);
    const headers = new Headers(baseInit.headers ?? {});
    headers.set("Content-Type", "application/json");
    headers.set("Accept", headers.get("Accept") ?? "text/event-stream");

    let originalBody: unknown = undefined;
    if (typeof baseInit.body === "string") {
      try {
        originalBody = JSON.parse(baseInit.body);
      } catch (error) {
        console.warn(
          "ProxiedAjoraRuntimeAgent: failed to parse request body for single route transport",
          error,
        );
        originalBody = undefined;
      }
    }

    const envelope: Record<string, unknown> = {
      method,
    };

    if (params && Object.keys(params).length > 0) {
      envelope.params = params;
    }

    if (originalBody !== undefined) {
      envelope.body = originalBody;
    }

    return {
      ...baseInit,
      headers,
      body: JSON.stringify(envelope),
    };
  }
}

// ============================================================================
// StatelessAjoraRuntimeAgent
// ============================================================================

export interface StatelessAjoraRuntimeAgentConfig
  extends Omit<HttpAgentConfig, "url"> {
  /**
   * Full URL the agent POSTs AG-UI run requests to. No path wrapping is
   * applied. Point this at a dedicated stateless endpoint, OR reuse the same
   * runtime URL as your main agent — in the latter case the backend should
   * branch on the `stateless: true` flag added to `forwardedProps` and skip
   * writing to the thread store.
   */
  url: string;
  transport?: AjoraRuntimeTransport;
}

/**
 * A one-shot, non-persistent variant of `ProxiedAjoraRuntimeAgent`. Intended
 * for provider agents in contexts like suggestions — where the client spins
 * up a fresh `threadId` per run and we don't want those runs materializing
 * as ghost threads in the thread store.
 *
 * Every outbound run injects `stateless: true` + `isEphemeral: true` into
 * `forwardedProps` so the backend can recognize the run and opt out of
 * persistence. Thread-management methods (`createThread`, `listThreads`,
 * `fetchHistory`) throw — this agent has no thread model by design.
 *
 * @example
 * // 1. Construct both agents at app boot.
 * const mainAgent = new ProxiedAjoraRuntimeAgent({
 *   runtimeUrl: "https://api.example.com",
 *   agentId: "default",
 * });
 * const suggestionsProvider = new StatelessAjoraRuntimeAgent({
 *   // Point at a dedicated stateless endpoint, or reuse the main URL and
 *   // branch on `forwardedProps.stateless === true` on the server.
 *   url: "https://api.example.com/agent/suggestions/run",
 *   agentId: "suggestions",
 * });
 *
 * // 2. Register both on the provider.
 * <AjoraProvider
 *   agents__unsafe_dev_only={{
 *     default: mainAgent,
 *     "suggestions-provider": suggestionsProvider,
 *   }}
 * >
 *   {children}
 * </AjoraProvider>
 *
 * // 3. Point suggestions at the stateless provider.
 * useConfigureSuggestions({
 *   available: "enabled",
 *   providerAgentId: "suggestions-provider",
 *   instructions: "Suggest three short follow-ups.",
 * });
 *
 * // 4. On the backend, honor the flag:
 * // if (body.forwardedProps?.stateless) { skipWriteToThreadStore(); }
 */
export class StatelessAjoraRuntimeAgent extends HttpAgent {
  private transport: AjoraRuntimeTransport;
  private statelessUrl: string;

  constructor(config: StatelessAjoraRuntimeAgentConfig) {
    if (!config.url) {
      throw new Error("StatelessAjoraRuntimeAgent requires a url.");
    }
    super({ ...config, url: config.url });
    this.statelessUrl = config.url;
    this.transport = config.transport ?? "rest";
  }

  public run(input: RunAgentInput): Observable<BaseEvent> {
    const annotated: RunAgentInput = {
      ...input,
      forwardedProps: {
        ...((input.forwardedProps as Record<string, unknown> | undefined) ?? {}),
        stateless: true,
        isEphemeral: true,
      },
    };

    if (this.transport === "single") {
      if (!this.agentId) {
        throw new Error(
          "StatelessAjoraRuntimeAgent requires agentId for the single-route transport.",
        );
      }
      const baseInit = super.requestInit(annotated);
      const headers = new Headers(baseInit.headers ?? {});
      headers.set("Content-Type", "application/json");
      headers.set("Accept", headers.get("Accept") ?? "text/event-stream");

      let body: unknown = undefined;
      if (typeof baseInit.body === "string") {
        try {
          body = JSON.parse(baseInit.body);
        } catch {
          body = undefined;
        }
      }

      const requestInit: RequestInit = {
        ...baseInit,
        headers,
        body: JSON.stringify({
          method: "agent/run",
          params: { agentId: this.agentId },
          body,
        }),
      };
      return streamEvents(
        this.statelessUrl,
        requestInit,
        this.abortController.signal,
        { isRun: true },
      );
    }

    return streamEvents(
      this.url,
      this.requestInit(annotated),
      this.abortController.signal,
      { isRun: true },
    );
  }

  async createThread(): Promise<never> {
    throw new Error(
      "StatelessAjoraRuntimeAgent does not support thread creation — it is stateless by design.",
    );
  }

  async listThreads(): Promise<never> {
    throw new Error(
      "StatelessAjoraRuntimeAgent does not support thread listing — it is stateless by design.",
    );
  }

  async fetchHistory(): Promise<never> {
    throw new Error(
      "StatelessAjoraRuntimeAgent does not support history fetch — it is stateless by design.",
    );
  }

  public override clone(): StatelessAjoraRuntimeAgent {
    const cloned = super.clone() as StatelessAjoraRuntimeAgent;
    cloned.transport = this.transport;
    cloned.statelessUrl = this.statelessUrl;
    return cloned;
  }
}
