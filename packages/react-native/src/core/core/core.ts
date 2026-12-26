import { AbstractAgent, Context, State } from "../../ag-ui";
import { AjoraError, type RuntimeModelInfo } from "../../shared";
import {
  FrontendTool,
  SuggestionsConfig,
  AjoraRuntimeTransport,
} from "../types";
import { AgentRegistry, AjoraCoreAddAgentParams } from "./agent-registry";
import { ContextStore } from "./context-store";
import {
  SuggestionEngine,
  AjoraCoreGetSuggestionsResult,
} from "./suggestion-engine";

// Re-export suggestion result type
export type { AjoraCoreGetSuggestionsResult };
import {
  RunHandler,
  AjoraCoreRunAgentParams,
  AjoraCoreConnectAgentParams,
  AjoraCoreLoadHistoryParams,
  AjoraCoreHasMessageParams,
  AjoraCoreGetToolParams,
} from "./run-handler";
import {
  ProxiedAjoraRuntimeAgent,
  type FetchHistoryResponse,
  type CreateThreadRequest,
  type ListThreadsRequest,
  type ListThreadsResponse,
  type ThreadRecord,
} from "../agent";
import { StateManager } from "./state-manager";
import {
  AjoraCoreErrorCode,
  AjoraCoreRuntimeConnectionStatus,
  AjoraCoreFriendsAccess,
  AjoraCoreSubscriber,
  AjoraCoreSubscription,
} from "./core-types";

// Re-export types from core-types for backwards compatibility
export {
  AjoraCoreErrorCode,
  AjoraCoreRuntimeConnectionStatus,
  AjoraCoreFriendsAccess,
  AjoraCoreSubscriber,
  AjoraCoreSubscription,
} from "./core-types";

/** Configuration options for `AjoraCore`. */
export interface AjoraCoreConfig {
  /** The endpoint of the AjoraRuntime. */
  runtimeUrl?: string;
  /** Transport style for AjoraRuntime endpoints. Defaults to REST. */
  runtimeTransport?: AjoraRuntimeTransport;
  /** Mapping from agent name to its `AbstractAgent` instance. For development only - production requires AjoraRuntime. */
  agents__unsafe_dev_only?: Record<string, AbstractAgent>;
  /** Headers appended to every HTTP request made by `AjoraCore`. */
  headers?: Record<string, string>;
  /** Properties sent as `forwardedProps` to the AG-UI agent. */
  properties?: Record<string, unknown>;
  /** Ordered collection of frontend tools available to the core. */
  tools?: FrontendTool<any>[];
  /** Suggestions config for the core. */
  suggestionsConfig?: SuggestionsConfig[];
  /**
   * How many times in a row an agent may be run again automatically, with the
   * results of its frontend tools, after one run started by the app. When the
   * limit is reached the run ends normally and `onError` reports
   * `FOLLOW_UP_LIMIT_REACHED`. `0` turns follow-up runs off, `Infinity` removes
   * the limit.
   * @default 25
   */
  maxFollowUpRuns?: number;
}

export type { AjoraCoreAddAgentParams };
export type {
  AjoraCoreRunAgentParams,
  AjoraCoreConnectAgentParams,
  AjoraCoreLoadHistoryParams,
  AjoraCoreGetToolParams,
};
export type {
  FetchHistoryResponse,
  ThreadRecord,
  CreateThreadRequest,
  ListThreadsRequest,
  ListThreadsResponse,
} from "../agent";

export interface AjoraCoreStopAgentParams {
  agent: AbstractAgent;
}

function isSameRecord(
  a: Record<string, string>,
  b: Record<string, string>,
): boolean {
  const keys = Object.keys(a);
  return (
    keys.length === Object.keys(b).length &&
    keys.every((key) => key in b && a[key] === b[key])
  );
}

export class AjoraCore {
  private _headers: Record<string, string>;
  private _properties: Record<string, unknown>;

  private subscribers: Set<AjoraCoreSubscriber> = new Set();

  // Delegate classes
  private agentRegistry: AgentRegistry;
  private contextStore: ContextStore;
  private suggestionEngine: SuggestionEngine;
  private runHandler: RunHandler;
  private stateManager: StateManager;

  constructor({
    runtimeUrl,
    runtimeTransport = "rest",
    headers = {},
    properties = {},
    agents__unsafe_dev_only = {},
    tools = [],
    suggestionsConfig = [],
    maxFollowUpRuns,
  }: AjoraCoreConfig) {
    this._headers = headers;
    this._properties = properties;

    // Cast `this` to the friends interface once at the construction boundary.
    // Required because the class's private/protected members aren't structurally
    // assignable to the interface's public surface — the double-cast through
    // `unknown` is the only way to bridge them without widening visibility.
    const friends = this as unknown as AjoraCoreFriendsAccess;

    // Initialize delegate classes
    this.agentRegistry = new AgentRegistry(this);
    this.contextStore = new ContextStore(friends);
    this.suggestionEngine = new SuggestionEngine(friends);
    this.runHandler = new RunHandler(friends);
    this.stateManager = new StateManager(this);

    // Initialize each subsystem
    this.agentRegistry.initialize(agents__unsafe_dev_only);
    this.runHandler.initialize(tools, maxFollowUpRuns);
    this.suggestionEngine.initialize(suggestionsConfig);
    this.stateManager.initialize();

    this.agentRegistry.setRuntimeTransport(runtimeTransport);
    this.agentRegistry.setRuntimeUrl(runtimeUrl);

    // Subscribe to agent changes to track state for new agents
    this.subscribe({
      onAgentsChanged: ({ agents }) => {
        Object.values(agents).forEach((agent) => {
          if (agent.agentId) {
            this.stateManager.subscribeToAgent(agent);
          }
        });
      },
    });
  }

  /**
   * Internal method used by delegate classes and subclasses to notify subscribers
   */
  protected async notifySubscribers(
    handler: (subscriber: AjoraCoreSubscriber) => void | Promise<void>,
    errorMessage: string,
  ): Promise<void> {
    await Promise.all(
      Array.from(this.subscribers).map(async (subscriber) => {
        try {
          await handler(subscriber);
        } catch (error) {
          console.error(errorMessage, error);
        }
      }),
    );
  }

  /**
   * Internal method used by delegate classes to emit errors
   */
  async emitError({
    error,
    code,
    context = {},
  }: {
    error: unknown;
    code: AjoraCoreErrorCode;
    context?: Record<string, any>;
  }): Promise<void> {
    const ajoraError = AjoraError.from(error);
    if (ajoraError.kind === "aborted") return;
    if (process.env.NODE_ENV === "development") {
      const { kind, status, requestId, message } = ajoraError;
      const facts = [code, kind, status && `HTTP ${status}`, requestId];
      console.info(`[ajora] ${facts.filter(Boolean).join(" · ")}: ${message}`);
    }
    await this.notifySubscribers(
      (subscriber) =>
        subscriber.onError?.({
          ajora: this,
          error: ajoraError,
          code,
          context,
        }),
      "Subscriber onError error:",
    );
  }

  /**
   * Snapshot accessors
   */
  get context(): Readonly<Record<string, Context>> {
    return this.contextStore.context;
  }

  get agents(): Readonly<Record<string, AbstractAgent>> {
    return this.agentRegistry.agents;
  }

  get tools(): Readonly<FrontendTool<any>[]> {
    return this.runHandler.tools;
  }

  get runtimeUrl(): string | undefined {
    return this.agentRegistry.runtimeUrl;
  }

  setRuntimeUrl(runtimeUrl: string | undefined): void {
    this.agentRegistry.setRuntimeUrl(runtimeUrl);
  }

  get runtimeTransport(): AjoraRuntimeTransport {
    return this.agentRegistry.runtimeTransport;
  }

  setRuntimeTransport(runtimeTransport: AjoraRuntimeTransport): void {
    this.agentRegistry.setRuntimeTransport(runtimeTransport);
  }

  get runtimeVersion(): string | undefined {
    return this.agentRegistry.runtimeVersion;
  }

  get headers(): Readonly<Record<string, string>> {
    return this._headers;
  }

  get properties(): Readonly<Record<string, unknown>> {
    return this._properties;
  }

  get runtimeConnectionStatus(): AjoraCoreRuntimeConnectionStatus {
    return this.agentRegistry.runtimeConnectionStatus;
  }

  /**
   * Connect to the runtime now instead of waiting for the next automatic retry,
   * e.g. from a "Try again" button, and the same for answers whose connection
   * broke. Does nothing without a runtime URL, while connecting or when
   * connected. Never throws: watch the connection status for the outcome.
   */
  async retryRuntimeConnection(): Promise<void> {
    for (const agent of Object.values(this.agents)) {
      if (agent instanceof ProxiedAjoraRuntimeAgent) agent.reconnectNow();
    }
    await this.agentRegistry.retryConnection();
  }

  /**
   * Stop background work (the automatic connection retries) when this core is
   * no longer used. Setting the runtime URL again resumes it, so this is safe
   * as a React effect cleanup.
   */
  dispose(): void {
    this.agentRegistry.dispose();
  }

  get models(): Readonly<RuntimeModelInfo[]> {
    return this.agentRegistry.models;
  }

  get extraData(): Readonly<Record<string, unknown>> {
    return this.agentRegistry.extraData;
  }

  /**
   * Configuration updates
   */
  setHeaders(headers: Record<string, string>): void {
    const haveChanged = !isSameRecord(this._headers, headers);
    this._headers = headers;
    if (haveChanged) {
      this.agentRegistry.handleHeadersChanged();
    }
    this.agentRegistry.applyHeadersToAgents(
      this.agentRegistry.agents as Record<string, AbstractAgent>,
    );
    void this.notifySubscribers(
      (subscriber) =>
        subscriber.onHeadersChanged?.({
          ajora: this,
          headers: this.headers,
        }),
      "Subscriber onHeadersChanged error:",
    );
  }

  setProperties(properties: Record<string, unknown>): void {
    this._properties = properties;
    void this.notifySubscribers(
      (subscriber) =>
        subscriber.onPropertiesChanged?.({
          ajora: this,
          properties: this.properties,
        }),
      "Subscriber onPropertiesChanged error:",
    );
  }

  /**
   * Agent management (delegated to AgentRegistry)
   */
  setAgents__unsafe_dev_only(agents: Record<string, AbstractAgent>): void {
    this.agentRegistry.setAgents__unsafe_dev_only(agents);
  }

  addAgent__unsafe_dev_only(params: AjoraCoreAddAgentParams): void {
    this.agentRegistry.addAgent__unsafe_dev_only(params);
  }

  removeAgent__unsafe_dev_only(id: string): void {
    this.agentRegistry.removeAgent__unsafe_dev_only(id);
  }

  getAgent(id: string): AbstractAgent | undefined {
    return this.agentRegistry.getAgent(id);
  }

  /**
   * Context management (delegated to ContextStore)
   */
  addContext(context: Context): string {
    return this.contextStore.addContext(context);
  }

  removeContext(id: string): void {
    this.contextStore.removeContext(id);
  }

  /**
   * Suggestions management (delegated to SuggestionEngine)
   */
  addSuggestionsConfig(config: SuggestionsConfig): string {
    return this.suggestionEngine.addSuggestionsConfig(config);
  }

  removeSuggestionsConfig(id: string): void {
    this.suggestionEngine.removeSuggestionsConfig(id);
  }

  reloadSuggestions(agentId: string): void {
    this.suggestionEngine.reloadSuggestions(agentId);
  }

  clearSuggestions(agentId: string): void {
    this.suggestionEngine.clearSuggestions(agentId);
  }

  getSuggestions(agentId: string): AjoraCoreGetSuggestionsResult {
    return this.suggestionEngine.getSuggestions(agentId);
  }

  /**
   * Tool management (delegated to RunHandler)
   */
  addTool<T extends Record<string, unknown> = Record<string, unknown>>(
    tool: FrontendTool<T>,
  ): void {
    this.runHandler.addTool(tool);
  }

  removeTool(id: string, agentId?: string): void {
    this.runHandler.removeTool(id, agentId);
  }

  getTool(params: AjoraCoreGetToolParams): FrontendTool<any> | undefined {
    return this.runHandler.getTool(params);
  }

  setTools(tools: FrontendTool<any>[]): void {
    this.runHandler.setTools(tools);
  }

  /**
   * Subscription lifecycle
   */
  subscribe(subscriber: AjoraCoreSubscriber): AjoraCoreSubscription {
    this.subscribers.add(subscriber);

    // Return subscription with unsubscribe method
    return {
      unsubscribe: () => {
        this.subscribers.delete(subscriber);
      },
    };
  }

  /**
   * Agent connectivity (delegated to RunHandler)
   */
  async connectAgent(
    params: AjoraCoreConnectAgentParams,
  ): Promise<import("../../ag-ui").RunAgentResult> {
    return this.runHandler.connectAgent(params);
  }

  /**
   * Stop an agent: its stream, the frontend tools it is executing and any
   * follow-up run. Tool calls left without a result get an error result, so the
   * conversation can continue.
   */
  async stopAgent(params: AjoraCoreStopAgentParams): Promise<boolean> {
    this.runHandler.stopRuns(params.agent);
    const result = await (params.agent.abortRun() as
      | Promise<boolean>
      | void);
    return result ?? false;
  }

  async runAgent(
    params: AjoraCoreRunAgentParams,
  ): Promise<import("../../ag-ui").RunAgentResult> {
    return this.runHandler.runAgent(params);
  }

  /**
   * Ask again what the user had not answered when the app was closed. See
   * {@link RunHandler.resumeToolCalls}.
   */
  resumeToolCalls(
    params: AjoraCoreRunAgentParams,
  ): Promise<import("../../ag-ui").RunAgentResult> | undefined {
    return this.runHandler.resumeToolCalls(params);
  }

  /** Whether the server has a message. See {@link RunHandler.hasMessage}. */
  hasMessage(params: AjoraCoreHasMessageParams): Promise<boolean> {
    return this.runHandler.hasMessage(params);
  }

  /**
   * Load persisted history for a thread and merge it into the agent's
   * in-memory `messages` array. See {@link RunHandler.loadHistory}.
   */
  async loadHistory(
    params: AjoraCoreLoadHistoryParams,
  ): Promise<FetchHistoryResponse> {
    return this.runHandler.loadHistory(params);
  }

  /**
   * Create a new thread on the server. Requires a runtime agent to derive
   * the server base URL and auth headers.
   */
  async createThread(
    agentId: string,
    request: CreateThreadRequest,
  ): Promise<ThreadRecord> {
    const agent = this.getAgent(agentId);
    if (!(agent instanceof ProxiedAjoraRuntimeAgent)) {
      throw new AjoraError(
        `createThread requires a runtime-proxied agent (got ${agent?.constructor.name ?? "null"} for "${agentId}")`,
        { kind: "configuration" },
      );
    }
    return this.reportThreadFailure(agentId, agent.createThread(request));
  }

  /**
   * List threads for a given resource (user) from the server.
   */
  async listThreads(
    agentId: string,
    request: ListThreadsRequest,
  ): Promise<ListThreadsResponse> {
    const agent = this.getAgent(agentId);
    if (!(agent instanceof ProxiedAjoraRuntimeAgent)) {
      throw new AjoraError(
        `listThreads requires a runtime-proxied agent (got ${agent?.constructor.name ?? "null"} for "${agentId}")`,
        { kind: "configuration" },
      );
    }
    return this.reportThreadFailure(agentId, agent.listThreads(request));
  }

  private async reportThreadFailure<T>(
    agentId: string,
    request: Promise<T>,
  ): Promise<T> {
    try {
      return await request;
    } catch (error) {
      await this.emitError({
        error,
        code: AjoraCoreErrorCode.THREAD_REQUEST_FAILED,
        context: { agentId },
      });
      throw error;
    }
  }

  /**
   * State management (delegated to StateManager)
   */
  getStateByRun(
    agentId: string,
    threadId: string,
    runId: string,
  ): State | undefined {
    return this.stateManager.getStateByRun(agentId, threadId, runId);
  }

  getRunIdForMessage(
    agentId: string,
    threadId: string,
    messageId: string,
  ): string | undefined {
    return this.stateManager.getRunIdForMessage(agentId, threadId, messageId);
  }

  getRunIdsForThread(agentId: string, threadId: string): string[] {
    return this.stateManager.getRunIdsForThread(agentId, threadId);
  }

  /**
   * Internal method used by RunHandler to build frontend tools
   */
  private buildFrontendTools(agentId?: string): import("../../ag-ui").Tool[] {
    return this.runHandler.buildFrontendTools(agentId);
  }
}
