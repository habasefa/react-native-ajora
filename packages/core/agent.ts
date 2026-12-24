import {
  BaseEvent,
  EventType,
  HttpAgent,
  HttpAgentConfig,
  Message,
  RunAgentInput,
  RunAgentResult,
  AgentSubscriber,
  RunAgentParameters,
  runHttpRequest,
  transformHttpEventStream,
} from "@ag-ui/client";
import { Observable } from "rxjs";
import { AjoraRuntimeTransport } from "./types";
import { AjoraError, randomUUID } from "../shared";
import { requestJson } from "./utils/request";
import { patchedRunHttpRequest } from "../shared/http-request-patch";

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

export class ProxiedAjoraRuntimeAgent extends HttpAgent {
  runtimeUrl?: string;
  private transport: AjoraRuntimeTransport;
  private singleEndpointUrl?: string;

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
    try {
      this.abortController.abort();
    } catch {
      /* best-effort */
    }
    try {
      (this as unknown as { isRunning: boolean }).isRunning = false;
    } catch {
      /* best-effort */
    }

    if (!this.agentId || !this.threadId) {
      return false;
    }

    if (typeof fetch === "undefined") {
      return false;
    }

    const sendStop = async (
      url: string,
      init: RequestInit,
    ): Promise<boolean> => {
      try {
        const response = await fetch(url, init);
        if (!response.ok) {
          console.warn(
            `ProxiedAjoraRuntimeAgent: stop request returned ${response.status}`,
          );
          return false;
        }
        return true;
      } catch (error) {
        console.error(
          "ProxiedAjoraRuntimeAgent: stop request failed",
          error,
        );
        return false;
      }
    };

    if (this.transport === "single") {
      if (!this.singleEndpointUrl) {
        return false;
      }

      return sendStop(this.singleEndpointUrl, {
        method: "POST",
        headers: new Headers({
          ...this.headers,
          "Content-Type": "application/json",
        }),
        body: JSON.stringify({
          method: "agent/stop",
          params: {
            agentId: this.agentId,
            threadId: this.threadId,
          },
        }),
      });
    }

    if (!this.runtimeUrl) {
      return false;
    }

    const stopUrl = `${this.runtimeUrl}/agent/${encodeURIComponent(this.agentId)}/stop/${encodeURIComponent(this.threadId)}`;

    return sendStop(stopUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...this.headers,
      },
    });
  }

  connect(input: RunAgentInput): Observable<BaseEvent> {
    if (this.transport === "single") {
      if (!this.singleEndpointUrl) {
        throw new AjoraError("Single endpoint transport requires a runtimeUrl", {
          kind: "configuration",
        });
      }

      const requestInit = this.createSingleRouteRequestInit(
        input,
        "agent/connect",
        {
          agentId: this.agentId!,
        },
      );
      return streamEvents(
        this.singleEndpointUrl,
        requestInit,
        this.abortController.signal,
        { isRun: false },
      );
    }

    return streamEvents(
      `${this.runtimeUrl}/agent/${encodeURIComponent(this.agentId!)}/connect`,
      this.requestInit(input),
      this.abortController.signal,
      { isRun: false },
    );
  }

  /**
   * How long `agent/connect` may take to deliver its first event. A server that
   * accepts the connection but never sends one (a common dev-server bug for
   * empty threads) would otherwise keep `isRunning` true and lock the chat input
   * in "processing" mode.
   *
   * There is deliberately no limit after that: a live answer can take minutes,
   * and the keep-alive comments a server sends meanwhile are not visible here,
   * so silence does not mean that the connection is dead.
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
              (this as unknown as { isRunning: boolean }).isRunning = false;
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

  public run(input: RunAgentInput): Observable<BaseEvent> {
    if (this.transport === "single") {
      if (!this.singleEndpointUrl) {
        throw new AjoraError("Single endpoint transport requires a runtimeUrl", {
          kind: "configuration",
        });
      }

      const requestInit = this.createSingleRouteRequestInit(
        input,
        "agent/run",
        {
          agentId: this.agentId!,
        },
      );
      return streamEvents(
        this.singleEndpointUrl,
        requestInit,
        this.abortController.signal,
        { isRun: true },
      );
    }

    return streamEvents(
      this.url,
      this.requestInit(input),
      this.abortController.signal,
      { isRun: true },
    );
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
      messages: payload.messages,
      hasMore: payload.hasMore,
      oldestMessageId: payload.oldestMessageId ?? null,
    };
  }

  /**
   * Derive the base URL for thread management endpoints.
   *
   * For the single-endpoint transport the runtimeUrl IS the single route,
   * so we strip the last path segment to get the server origin/base.
   * For REST transport the runtimeUrl is already the server base.
   */
  private get threadsBaseUrl(): string | null {
    if (!this.runtimeUrl) return null;
    if (this.transport === "single") {
      // e.g. "https://host/api/copilotkit" → "https://host"
      try {
        const url = new URL(this.runtimeUrl);
        return url.origin;
      } catch {
        // runtimeUrl may be a relative path in dev — strip the last segment.
        const idx = this.runtimeUrl.lastIndexOf("/");
        return idx > 0 ? this.runtimeUrl.slice(0, idx) : this.runtimeUrl;
      }
    }
    return this.runtimeUrl;
  }

  /**
   * Create a new thread on the server.
   */
  async createThread(
    request: CreateThreadRequest,
  ): Promise<ThreadRecord> {
    const base = this.threadsBaseUrl;
    if (!base) {
      throw new AjoraError("No runtimeUrl configured for thread management", { kind: "configuration" });
    }

    const headers = new Headers({
      ...(this.headers ?? {}),
      "Content-Type": "application/json",
      Accept: "application/json",
    });

    const { signal, ...body } = request;
    // Not retried: the thread may exist although the answer got lost.
    return requestJson<ThreadRecord>(`${base}/magnus/threads`, {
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
    const base = this.threadsBaseUrl;
    if (!base) {
      throw new AjoraError("No runtimeUrl configured for thread management", { kind: "configuration" });
    }

    const headers = new Headers({
      ...(this.headers ?? {}),
      Accept: "application/json",
    });

    const params = new URLSearchParams();
    params.set("resourceId", request.resourceId);
    if (request.cursor) params.set("cursor", request.cursor);
    if (request.limit != null) params.set("limit", String(request.limit));

    const payload = await requestJson<Partial<ListThreadsResponse>>(
      `${base}/magnus/threads?${params.toString()}`,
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
 * as ghost threads in the magnus thread store.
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

/**
 * Send an AG-UI request and stream its events. Every request has to go through
 * here: AG-UI's own `HttpAgent.run` cannot read a streamed body in React Native.
 *
 * Every failure of the stream leaves here as an `AjoraError`.
 */
function streamEvents(
  url: string,
  requestInit: RequestInit,
  signal: AbortSignal,
  { isRun }: { isRun: boolean },
): Observable<BaseEvent> {
  return new Observable((subscriber) => {
    // Detaching from a run, e.g. on a thread switch, only unsubscribes. The
    // request needs its own controller, or it would stay open until the server
    // answers.
    const request = new AbortController();
    const abort = () => request.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort);

    let hasEvents = false;
    let isRunOpen = false;
    const events = transformHttpEventStream(
      patchedRunHttpRequest(
        url,
        { ...requestInit, signal: request.signal },
        runHttpRequest,
      ),
    ).subscribe({
      next: (event) => {
        hasEvents = true;
        if (event.type === EventType.RUN_STARTED) {
          isRunOpen = true;
        } else if (
          event.type === EventType.RUN_FINISHED ||
          event.type === EventType.RUN_ERROR
        ) {
          isRunOpen = false;
        }
        subscriber.next(event);
      },
      error: (error) => {
        // A stopped request ends quietly. How it fails depends on the fetch
        // implementation and on how far it got: an abort error, a parse error
        // of a truncated event, or a network error.
        if (signal.aborted) {
          subscriber.complete();
          return;
        }
        const failure = AjoraError.from(error, { fallback: "network" });
        subscriber.error(
          hasEvents && (failure.kind === "network" || failure.kind === "timeout")
            ? AjoraError.from(failure, { kind: "interrupted" })
            : failure,
        );
      },
      complete: () => {
        if (signal.aborted) {
          subscriber.complete();
        } else if (isRunOpen) {
          // A proxy or a crashed server can end the response cleanly halfway.
          // Without this, a cut-off answer would look like a complete one.
          subscriber.error(
            new AjoraError(
              "The stream ended before the run did: no RUN_FINISHED or RUN_ERROR event arrived",
              { kind: "interrupted" },
            ),
          );
        } else if (isRun && !hasEvents) {
          subscriber.error(
            new AjoraError("The agent answered without any AG-UI event", {
              kind: "protocol",
            }),
          );
        } else {
          subscriber.complete();
        }
      },
    });
    return () => {
      events.unsubscribe();
      signal.removeEventListener("abort", abort);
      abort();
    };
  });
}
