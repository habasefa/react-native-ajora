import {
  AbstractAgent,
  AgentSubscriber,
  HttpAgent,
  Message,
  RunAgentResult,
  Tool,
  ToolCall,
} from "../../ag-ui";
import { AjoraError, randomUUID, logger } from "../../shared";
import { mergeHistory } from "../utils/merge-history";
import { toRunError } from "../utils/run-error";
import { zodToJsonSchema } from "zod-to-json-schema";
import { AjoraCoreErrorCode, type AjoraCoreFriendsAccess } from "./core-types";
import { FrontendTool } from "../types";
import { ProxiedAjoraRuntimeAgent, type FetchHistoryResponse } from "../agent";

export interface AjoraCoreRunAgentParams {
  agent: AbstractAgent;
  /** Optional model ID to forward to the runtime as `model` in forwardedProps */
  modelId?: string;
}

export interface AjoraCoreConnectAgentParams {
  agent: AbstractAgent;
  /** Optional model ID to forward to the runtime as `model` in forwardedProps */
  modelId?: string;
}

export interface AjoraCoreHasMessageParams {
  agent: AbstractAgent;
  threadId: string;
  messageId: string;
}

export interface AjoraCoreLoadHistoryParams {
  agent: AbstractAgent;
  threadId: string;
  /** Cursor: return messages that appear BEFORE this message id (load earlier). */
  beforeMessageId?: string;
  /** Page size (default 50, server clamps to [1, 200]). */
  limit?: number;
  /** Optional signal to abort the request (e.g. on thread switch). */
  signal?: AbortSignal;
}

export interface AjoraCoreGetToolParams {
  toolName: string;
  agentId?: string;
}

/** Default for `AjoraCoreConfig.maxFollowUpRuns`. */
export const DEFAULT_MAX_FOLLOW_UP_RUNS = 25;

const STOPPED_TOOL_ERROR =
  "The run was stopped before this tool call completed. Do not assume that it succeeded.";

const INTERRUPTED_TOOL_ERROR =
  "The app was closed before this tool call completed. It is unknown whether it did its work.";

/**
 * Everything that belongs to one run started by the app: the run itself, the
 * tools it calls and its automatic follow-up runs. Stopping aborts the whole
 * session, and only that session.
 */
interface RunSession {
  agent: AbstractAgent;
  threadId: string;
  controller: AbortController;
  onAbort: () => void;
  modelId?: string;
  followUpRuns: number;
  /**
   * Tool calls already handled in this session, so a TOOL_CALL_START that the
   * server sends twice (e.g. after a network hiccup) executes once.
   */
  executedToolCallIds: Set<string>;
  /** The server ended the session's latest run with a RUN_ERROR event. */
  hasRunError: boolean;
  /**
   * What `onRunFailed` said about the latest run. The run rejects with the same
   * error right after, unless a subscriber of the app handled it.
   */
  failure?: unknown;
  /** Messages the agent already had when the session started. */
  priorMessageIds: Set<string>;
  /**
   * Messages the agent had when the next session on the same agent started.
   * Anything newer belongs to that session.
   */
  lastMessageIds?: Set<string>;
}

/**
 * Handles agent execution, tool calling, and agent connectivity for AjoraCore.
 * Manages the complete lifecycle of agent runs including tool execution and follow-ups.
 */
export class RunHandler {
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  private _tools: FrontendTool<any>[] = [];
  private _maxFollowUpRuns = DEFAULT_MAX_FOLLOW_UP_RUNS;
  private _sessions = new WeakMap<AbstractAgent, Set<RunSession>>();

  constructor(private core: AjoraCoreFriendsAccess) {}

  /**
   * Get all tools as a readonly array
   */
  get tools(): Readonly<FrontendTool<any>[]> {
    return this._tools;
  }

  /**
   * Initialize with tools
   */
  initialize(
    tools: FrontendTool<any>[],
    maxFollowUpRuns: number = DEFAULT_MAX_FOLLOW_UP_RUNS,
  ): void {
    this._tools = tools;
    this._maxFollowUpRuns = maxFollowUpRuns;
  }

  /**
   * Add a tool to the registry
   */
  addTool<T extends Record<string, unknown> = Record<string, unknown>>(
    tool: FrontendTool<T>,
  ): void {
    // Check if a tool with the same name and agentId already exists
    const existingToolIndex = this._tools.findIndex(
      (t) => t.name === tool.name && t.agentId === tool.agentId,
    );

    if (existingToolIndex !== -1) {
      logger.warn(
        `Tool already exists: '${tool.name}' for agent '${tool.agentId || "global"}', skipping.`,
      );
      return;
    }

    this._tools.push(tool);
  }

  /**
   * Remove a tool by name and optionally by agentId
   */
  removeTool(id: string, agentId?: string): void {
    this._tools = this._tools.filter((tool) => {
      // Remove tool if both name and agentId match
      if (agentId !== undefined) {
        return !(tool.name === id && tool.agentId === agentId);
      }
      // If no agentId specified, only remove global tools with matching name
      return !(tool.name === id && !tool.agentId);
    });
  }

  /**
   * Get a tool by name and optionally by agentId.
   * If agentId is provided, it will first look for an agent-specific tool,
   * then fall back to a global tool with the same name.
   */
  getTool(params: AjoraCoreGetToolParams): FrontendTool<any> | undefined {
    const { toolName, agentId } = params;

    // If agentId is provided, first look for agent-specific tool
    if (agentId) {
      const agentTool = this._tools.find(
        (tool) => tool.name === toolName && tool.agentId === agentId,
      );
      if (agentTool) {
        return agentTool;
      }
    }

    // Fall back to global tool (no agentId)
    return this._tools.find((tool) => tool.name === toolName && !tool.agentId);
  }

  /**
   * Set all tools at once. Replaces existing tools.
   */
  setTools(tools: FrontendTool<any>[]): void {
    this._tools = [...tools];
  }

  /**
   * Connect an agent (establish initial connection)
   */
  async connectAgent({
    agent,
    modelId,
  }: AjoraCoreConnectAgentParams): Promise<RunAgentResult> {
    // The agent has moved on from these sessions' thread. A tool that waits for
    // the user there can no longer be answered, and would keep the run open.
    for (const earlier of [...(this._sessions.get(agent) ?? [])]) {
      if (earlier.threadId !== agent.threadId) earlier.controller.abort();
    }

    const session = this.startSession(agent, modelId);
    const liveCallIds = new Set<string>();
    const liveCalls = agent.subscribe({
      onToolCallStartEvent: ({ event }) => void liveCallIds.add(event.toolCallId),
    });
    try {
      let runAgentResult: RunAgentResult;
      try {
        await agent.detachActiveRun();
        agent.setState({});

        if (agent instanceof HttpAgent) {
          agent.headers = {
            ...this.core.headers,
          };
        }

        runAgentResult = await agent.connectAgent(
          {
            forwardedProps: this.buildForwardedProps(session),
            tools: this.buildFrontendTools(agent.agentId),
            ...this.abortControllerParameter(session),
          },
          this.createAgentErrorSubscriber(session),
        );
      } catch (error) {
        throw await this.failSession(
          session,
          error,
          AjoraCoreErrorCode.AGENT_CONNECT_FAILED,
        );
      }

      // History that arrived meanwhile counts as new too. Its tools may have run
      // before the app was closed.
      const newMessages = runAgentResult.newMessages.filter(
        (message) =>
          message.role !== "assistant" ||
          !message.toolCalls?.length ||
          message.toolCalls.some(({ id }) => liveCallIds.has(id)),
      );
      return await this.processAgentResult(session, {
        ...runAgentResult,
        newMessages,
      });
    } finally {
      liveCalls.unsubscribe();
      this.endSession(session);
    }
  }

  /**
   * Load persisted history for a thread and merge it into the agent's
   * in-memory `messages` array.
   *
   * - When `beforeMessageId` is omitted (initial load): merges the fetched page
   *   with the messages that the agent has already.
   * - When `beforeMessageId` is provided (load earlier): prepends the fetched
   *   page to the existing messages, deduplicating by id so a stale cursor
   *   never produces duplicates.
   *
   * Returns the raw `FetchHistoryResponse` so the caller can drive pagination
   * UI (`hasMore`, `oldestMessageId`).
   */
  async loadHistory({
    agent,
    threadId,
    beforeMessageId,
    limit,
    signal,
  }: AjoraCoreLoadHistoryParams): Promise<FetchHistoryResponse> {
    if (!(agent instanceof ProxiedAjoraRuntimeAgent)) {
      // Dev-only / non-proxied agents have no persistent backing store.
      return { messages: [], hasMore: false, oldestMessageId: null };
    }

    if (agent instanceof HttpAgent) {
      agent.headers = {
        ...this.core.headers,
      };
    }

    try {
      const response = await agent.fetchHistory({
        threadId,
        beforeMessageId,
        limit,
        signal,
      });
      // The agent may hold another thread by now.
      if (signal?.aborted) return response;

      if (beforeMessageId === undefined) {
        if (!agent.isRunning) {
          agent.pendingInterrupts = response.interrupts ?? [];
        }
        if (response.messages.length > 0) {
          agent.setMessages(
            mergeHistory(agent.messages ?? [], response.messages),
          );
        }
      } else if (response.messages.length > 0) {
        // Load earlier: prepend, deduping by id.
        const existing = agent.messages ?? [];
        const seen = new Set(existing.map((m) => m.id));
        const prepended: Message[] = [];
        for (const m of response.messages) {
          if (!seen.has(m.id)) {
            prepended.push(m);
            seen.add(m.id);
          }
        }
        agent.setMessages([...prepended, ...existing]);
      }

      return response;
    } catch (error) {
      const failure = AjoraError.from(error);
      const context: Record<string, any> = { threadId };
      if (agent.agentId) {
        context.agentId = agent.agentId;
      }
      if (failure.status !== undefined) {
        context.status = failure.status;
      }
      if (failure.retryAfterMs !== undefined) {
        context.retryAfterMs = failure.retryAfterMs;
      }
      await this.core.emitError({
        error: failure,
        code: historyErrorCode(failure),
        context,
      });
      throw failure;
    }
  }

  /**
   * Run an agent, execute the frontend tools it calls, and run it again with
   * their results until it needs no more of them.
   */
  async runAgent({
    agent,
    modelId,
    executedToolCallIds,
  }: AjoraCoreRunAgentParams & {
    executedToolCallIds?: Set<string>;
  }): Promise<RunAgentResult> {
    const session = this.startSession(agent, modelId, executedToolCallIds);
    try {
      return await this.runSession(session);
    } finally {
      this.endSession(session);
    }
  }

  /**
   * Ask again what the user had not answered when the app was closed: the calls
   * of tools with `waitsForUser` since the last question. The agent then goes on
   * with the answers, as if the app had been open all the time.
   *
   * Returns `undefined` if there is nothing to answer.
   */
  resumeToolCalls({
    agent,
    modelId,
  }: AjoraCoreRunAgentParams): Promise<RunAgentResult> | undefined {
    if (agent.isRunning) return undefined;
    const messages = agent.messages ?? [];
    const start = messages.map(({ role }) => role).lastIndexOf("user") + 1;
    const answered = new Set(
      messages.map((m) => (m.role === "tool" ? m.toolCallId : undefined)),
    );
    const open = messages
      .slice(start)
      .flatMap((message) =>
        message.role === "assistant"
          ? (message.toolCalls ?? []).map((call) => ({ message, call }))
          : [],
      )
      .filter(({ call }) => !answered.has(call.id));
    const waitsForUser = ({ call }: (typeof open)[number]) =>
      this.getTool({ toolName: call.function.name, agentId: agent.agentId })
        ?.waitsForUser === true;
    if (!open.some(waitsForUser)) return undefined;
    for (const { executedToolCallIds } of this._sessions.get(agent) ?? []) {
      if (open.some(({ call }) => executedToolCallIds.has(call.id))) {
        return undefined;
      }
    }

    // The model must hear of every call, but these may have done their work.
    for (const item of open) {
      if (waitsForUser(item)) continue;
      insertToolResult(
        agent,
        item.message.id,
        item.call.id,
        `Error: ${INTERRUPTED_TOOL_ERROR}`,
      );
    }
    const newMessages = agent.messages.slice(start);
    const session = this.startSession(agent, modelId);
    // Stopping leaves none of them open.
    for (const { id } of newMessages) session.priorMessageIds.delete(id);
    return this.processAgentResult(session, {
      result: undefined,
      newMessages,
    }).finally(() => this.endSession(session));
  }

  /**
   * Whether the server has a message, e.g. one that was sent just before the
   * app was closed. Rejects if that cannot be known. The server may store a
   * question only once it is answered, so ask when no run is active.
   */
  async hasMessage({
    agent,
    threadId,
    messageId,
  }: AjoraCoreHasMessageParams): Promise<boolean> {
    if (!(agent instanceof ProxiedAjoraRuntimeAgent)) {
      // Nobody else keeps the messages of such an agent.
      return (
        agent.threadId === threadId &&
        agent.messages.some(({ id }) => id === messageId)
      );
    }
    agent.headers = { ...this.core.headers };
    try {
      const { messages } = await agent.fetchHistory({ threadId });
      return messages.some(({ id }) => id === messageId);
    } catch (cause) {
      const error = AjoraError.from(cause);
      if (error.status === 404) return false;
      throw error;
    }
  }

  /**
   * Stop everything in progress for an agent: its stream, its tools and any
   * follow-up run.
   */
  stopRuns(agent: AbstractAgent): void {
    for (const session of [...(this._sessions.get(agent) ?? [])]) {
      session.controller.abort();
    }
  }

  private startSession(
    agent: AbstractAgent,
    modelId?: string,
    executedToolCallIds = new Set<string>(),
  ): RunSession {
    const priorMessageIds = new Set((agent.messages ?? []).map((m) => m.id));
    const session: RunSession = {
      agent,
      threadId: agent.threadId,
      controller: new AbortController(),
      onAbort: () => this.resolveOpenToolCalls(session),
      modelId,
      followUpRuns: 0,
      executedToolCallIds,
      hasRunError: false,
      priorMessageIds,
    };

    const sessions = this._sessions.get(agent) ?? new Set<RunSession>();
    for (const earlier of sessions) {
      earlier.lastMessageIds ??= priorMessageIds;
    }
    sessions.add(session);
    this._sessions.set(agent, sessions);

    // Synchronous on purpose: the user can send the next message right after
    // stopping, while a handler that ignores the signal is still working.
    session.controller.signal.addEventListener("abort", session.onAbort);
    return session;
  }

  private endSession(session: RunSession): void {
    const { signal } = session.controller;
    // The agent keeps this controller until its next run, so an abort can still
    // arrive once the session is over.
    signal.removeEventListener("abort", session.onAbort);
    // A stream that was cut may have delivered more tool calls after the stop.
    if (signal.aborted) {
      this.resolveOpenToolCalls(session);
    }
    this._sessions.get(session.agent)?.delete(session);
  }

  /**
   * Report a run that rejected, and return the error to reject with. A run that
   * was stopped on purpose is not a failure.
   */
  private async failSession(
    session: RunSession,
    cause: unknown,
    code: AjoraCoreErrorCode,
  ): Promise<unknown> {
    if (session.controller.signal.aborted) return cause;

    // The stream may have been cut in the middle of a tool call.
    this.resolveOpenToolCalls(session);
    const error = AjoraError.from(cause);
    const { agentId } = session.agent;
    await this.core.emitError({
      error,
      code,
      context: agentId ? { agentId } : {},
    });
    return error;
  }

  private buildForwardedProps(session: RunSession): Record<string, unknown> {
    return {
      ...this.core.properties,
      ...(session.modelId ? { model: session.modelId } : {}),
    };
  }

  /**
   * `HttpAgent.abortRun` aborts the controller the run was given, so sharing
   * the session's makes a direct `agent.abortRun()` stop the whole session.
   */
  private abortControllerParameter(session: RunSession): {
    abortController?: AbortController;
  } {
    return session.agent instanceof HttpAgent
      ? { abortController: session.controller }
      : {};
  }

  /**
   * Run a session's agent once, then process the result.
   */
  private async runSession(session: RunSession): Promise<RunAgentResult> {
    const { agent } = session;

    // Agent ID is guaranteed to be set by validateAndAssignAgentId
    if (agent.agentId) {
      void this.core.suggestionEngine.clearSuggestions(agent.agentId);
    }

    if (agent instanceof HttpAgent) {
      agent.headers = {
        ...this.core.headers,
      };
    }

    // A question of the agent, e.g. for an approval, is open until the next
    // run. AG-UI refuses a run that leaves one unanswered.
    agent.pendingInterrupts = [];
    session.hasRunError = false;
    session.failure = undefined;
    let runAgentResult: RunAgentResult;
    try {
      runAgentResult = await agent.runAgent(
        {
          forwardedProps: this.buildForwardedProps(session),
          tools: this.buildFrontendTools(agent.agentId),
          context: Object.values(this.core.context),
          ...this.abortControllerParameter(session),
        },
        this.createAgentErrorSubscriber(session),
      );
    } catch (error) {
      throw await this.failSession(
        session,
        error,
        AjoraCoreErrorCode.AGENT_RUN_FAILED,
      );
    }

    return this.processAgentResult(session, runAgentResult);
  }

  /**
   * Process agent result and execute tools.
   */
  private async processAgentResult(
    session: RunSession,
    runAgentResult: RunAgentResult,
  ): Promise<RunAgentResult> {
    const { agent, executedToolCallIds } = session;
    const { signal } = session.controller;
    const { newMessages } = runAgentResult;
    // Agent ID is guaranteed to be set by validateAndAssignAgentId
    const agentId = agent.agentId!;

    if (session.failure !== undefined && !signal.aborted) {
      await this.core.emitError({
        error: session.failure,
        code: AjoraCoreErrorCode.AGENT_RUN_FAILED_EVENT,
        context: { agentId, source: "onRunFailed" },
      });
    }

    // The app moved this agent to another thread, whose messages it holds now.
    if (agent.threadId !== session.threadId) return runAgentResult;

    if (session.hasRunError || session.failure !== undefined) {
      // The calls of a failed run may be cut off, and the user decides whether
      // it runs again.
      this.resolveOpenToolCalls(session);
      return runAgentResult;
    }

    let needsFollowUp = false;

    for (const message of newMessages) {
      if (message.role === "assistant") {
        for (const toolCall of message.toolCalls || []) {
          if (signal.aborted) break;
          // Skip if already executed in this session or if a response
          // already exists in the current batch.
          if (executedToolCallIds.has(toolCall.id)) continue;
          if (
            newMessages.findIndex(
              (m) => m.role === "tool" && m.toolCallId === toolCall.id,
            ) !== -1
          ) {
            continue;
          }

          executedToolCallIds.add(toolCall.id);

          const tool =
            this.getTool({
              toolName: toolCall.function.name,
              agentId: agent.agentId,
            }) ?? this.getTool({ toolName: "*", agentId: agent.agentId });
          if (
            tool &&
            (await this.executeTool(session, tool, toolCall, message, agentId))
          ) {
            needsFollowUp = true;
          }
        }
      }
    }

    if (needsFollowUp && !signal.aborted) {
      if (session.followUpRuns < this._maxFollowUpRuns) {
        session.followUpRuns++;
        return await this.runSession(session);
      }

      await this.core.emitError({
        error: new Error(
          `Stopped after ${this._maxFollowUpRuns} automatic follow-up runs in a row. ` +
            "The agent may be calling tools in a loop; raise `maxFollowUpRuns` if it needs more.",
        ),
        code: AjoraCoreErrorCode.FOLLOW_UP_LIMIT_REACHED,
        context: { agentId, maxFollowUpRuns: this._maxFollowUpRuns },
      });
    }

    // Suggestions belong to the newest session: a stopped one that ends late
    // must not replace them.
    if (!session.lastMessageIds) {
      void this.core.suggestionEngine.reloadSuggestions(agentId);
    }

    return runAgentResult;
  }

  /**
   * Execute one tool call and add its result to the agent's messages.
   * Returns whether the agent has to run again to see the result.
   */
  private async executeTool(
    session: RunSession,
    tool: FrontendTool<any>,
    toolCall: ToolCall,
    message: Message,
    agentId: string,
  ): Promise<boolean> {
    const { agent } = session;
    const { signal } = session.controller;
    const isWildcard =
      tool.name === "*" && toolCall.function.name !== tool.name;
    const toolType = isWildcard ? "wildcard" : "specific";

    let toolCallResult = "";
    let errorMessage: string | undefined;
    let isArgumentError = false;

    if (tool.handler) {
      const parsed = await parseToolArguments(tool, toolCall, isWildcard);
      if (signal.aborted) return false;

      if (parsed.error) {
        errorMessage = parsed.error.message;
        isArgumentError = true;
        await this.core.emitError({
          error: parsed.error,
          code: AjoraCoreErrorCode.TOOL_ARGUMENT_PARSE_FAILED,
          context: {
            agentId: agentId,
            toolCallId: toolCall.id,
            toolName: toolCall.function.name,
            rawArguments: toolCall.function.arguments,
            toolType,
            messageId: message.id,
          },
        });
      }

      await this.core.notifySubscribers(
        (subscriber) =>
          subscriber.onToolExecutionStart?.({
            ajora: this.core,
            toolCallId: toolCall.id,
            agentId: agentId,
            toolName: toolCall.function.name,
            args: parsed.args,
          }),
        "Subscriber onToolExecutionStart error:",
      );

      if (!errorMessage && !signal.aborted) {
        try {
          const result = await untilAborted(
            tool.handler(parsed.args, toolCall, { signal }),
            signal,
          );
          if (result === undefined || result === null) {
            toolCallResult = "";
          } else if (typeof result === "string") {
            toolCallResult = result;
          } else {
            toolCallResult = JSON.stringify(result);
          }
        } catch (error) {
          const handlerError =
            error instanceof Error ? error : new Error(String(error));
          errorMessage = handlerError.message;
          if (!signal.aborted) {
            await this.core.emitError({
              error: handlerError,
              code: AjoraCoreErrorCode.TOOL_HANDLER_FAILED,
              context: {
                agentId: agentId,
                toolCallId: toolCall.id,
                toolName: toolCall.function.name,
                parsedArgs: parsed.args,
                toolType,
                messageId: message.id,
              },
            });
          }
        }
      }

      if (signal.aborted) {
        errorMessage = STOPPED_TOOL_ERROR;
      }

      if (errorMessage) {
        toolCallResult = `Error: ${errorMessage}`;
      }

      await this.core.notifySubscribers(
        (subscriber) =>
          subscriber.onToolExecutionEnd?.({
            ajora: this.core,
            toolCallId: toolCall.id,
            agentId: agentId,
            toolName: toolCall.function.name,
            result: errorMessage ? "" : toolCallResult,
            error: errorMessage,
          }),
        "Subscriber onToolExecutionEnd error:",
      );
    }

    // The abort listener has already answered every open tool call.
    if (signal.aborted) return false;

    if (!insertToolResult(agent, message.id, toolCall.id, toolCallResult)) {
      return false;
    }

    // The model has to see an argument error to correct itself. A handler that
    // failed does not start a run on its own.
    return (!errorMessage || isArgumentError) && tool.followUp !== false;
  }

  /**
   * Give every unanswered tool call of a stopped session a result. Model
   * providers reject a history in which a tool call has none, which would make
   * the next user message fail.
   */
  private resolveOpenToolCalls(session: RunSession): void {
    const { agent, priorMessageIds, lastMessageIds } = session;
    if (agent.threadId !== session.threadId) return;

    const messages = agent.messages ?? [];
    const answered = new Set(
      messages.map((m) => (m.role === "tool" ? m.toolCallId : undefined)),
    );

    for (const message of messages) {
      if (message.role !== "assistant" || !message.toolCalls) continue;
      if (priorMessageIds.has(message.id)) continue;
      if (lastMessageIds && !lastMessageIds.has(message.id)) continue;
      for (const toolCall of message.toolCalls) {
        if (answered.has(toolCall.id)) continue;
        insertToolResult(
          agent,
          message.id,
          toolCall.id,
          `Error: ${STOPPED_TOOL_ERROR}`,
        );
      }
    }
  }

  /**
   * Build frontend tools for an agent
   */
  buildFrontendTools(agentId?: string): Tool[] {
    return this._tools
      .filter((tool) => !tool.agentId || tool.agentId === agentId)
      .map((tool) => ({
        name: tool.name,
        description: tool.description ?? "",
        parameters: createToolSchema(tool),
      }));
  }

  /**
   * Create an agent error subscriber
   */
  private createAgentErrorSubscriber(session: RunSession): AgentSubscriber {
    return {
      onRunFailed: ({ error }: { error: Error }) => {
        session.failure = error;
      },
      onRunErrorEvent: async ({ event }) => {
        session.hasRunError = true;
        // A stopped stream can end with a RUN_ERROR event.
        if (session.controller.signal.aborted) return;
        const { agentId } = session.agent;
        await this.core.emitError({
          error: toRunError(event),
          code: AjoraCoreErrorCode.AGENT_RUN_ERROR_EVENT,
          context: {
            source: "onRunErrorEvent",
            event,
            runtimeErrorCode: event?.code,
            ...(agentId ? { agentId } : {}),
          },
        });
      },
    };
  }
}

function historyErrorCode({ kind }: AjoraError): AjoraCoreErrorCode {
  switch (kind) {
    case "unauthorized":
    case "forbidden":
      return AjoraCoreErrorCode.HISTORY_UNAUTHORIZED;
    case "rate_limit":
      return AjoraCoreErrorCode.HISTORY_RATE_LIMITED;
    default:
      return AjoraCoreErrorCode.HISTORY_LOAD_FAILED;
  }
}

/**
 * Parse a tool call's arguments and validate them against the tool's schema.
 * On failure `args` is what could be parsed, for display and logging.
 */
async function parseToolArguments(
  tool: FrontendTool<any>,
  toolCall: ToolCall,
  isWildcard: boolean,
): Promise<{ args: any; error?: Error }> {
  const toolName = toolCall.function.name;
  // Models send nothing at all for tools without parameters.
  const rawArguments = toolCall.function.arguments?.trim() || "{}";

  let args: any;
  try {
    args = JSON.parse(rawArguments);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    return {
      args: isWildcard ? { toolName, args: undefined } : undefined,
      error: new Error(
        `The arguments for tool "${toolName}" are not valid JSON: ${reason}`,
      ),
    };
  }
  if (isWildcard) {
    args = { toolName, args };
  }

  if (typeof tool.parameters?.safeParseAsync !== "function") {
    return { args };
  }

  try {
    const validation = await tool.parameters.safeParseAsync(args);
    if (validation.success) {
      return { args: validation.data };
    }
    const issues = validation.error.issues
      .map(({ path, message }) => `${path.join(".") || "(root)"}: ${message}`)
      .join("; ");
    return {
      args,
      error: new Error(`Invalid arguments for tool "${toolName}": ${issues}`),
    };
  } catch (error) {
    // A refinement or transform in the schema threw.
    const reason = error instanceof Error ? error.message : String(error);
    return {
      args,
      error: new Error(
        `The arguments for tool "${toolName}" could not be validated: ${reason}`,
      ),
    };
  }
}

/** Settle with `promise`, or reject as soon as `signal` aborts. */
function untilAborted<T>(promise: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => reject(new Error(STOPPED_TOOL_ERROR));
    signal.addEventListener("abort", onAbort);
    if (signal.aborted) onAbort();
    Promise.resolve(promise)
      .then(resolve, reject)
      .finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/**
 * Add a tool result right after the assistant message that called the tool.
 * Returns false when that message is gone, e.g. because the thread changed
 * while the tool was running.
 */
function insertToolResult(
  agent: AbstractAgent,
  messageId: string,
  toolCallId: string,
  content: string,
): boolean {
  const messages = agent.messages;
  const messageIndex = messages.findIndex((m) => m.id === messageId);
  if (messageIndex === -1) {
    return false;
  }
  agent.setMessages([
    ...messages.slice(0, messageIndex),
    withParsableArguments(messages[messageIndex]!, toolCallId),
    { id: randomUUID(), role: "tool" as const, toolCallId, content },
    ...messages.slice(messageIndex + 1),
  ]);
  return true;
}

/**
 * Arguments that are empty, malformed or cut off by a stop would break the next
 * request: runtimes parse them again when they convert the history for the
 * model provider.
 */
function withParsableArguments(message: Message, toolCallId: string): Message {
  if (message.role !== "assistant") return message;
  const toolCall = message.toolCalls?.find((call) => call.id === toolCallId);
  if (!toolCall) return message;
  try {
    JSON.parse(toolCall.function.arguments);
    return message;
  } catch {
    return {
      ...message,
      toolCalls: message.toolCalls!.map((call) =>
        call.id === toolCallId
          ? { ...call, function: { ...call.function, arguments: "{}" } }
          : call,
      ),
    };
  }
}

/**
 * Empty tool schema constant
 */
const EMPTY_TOOL_SCHEMA = {
  type: "object",
  properties: {},
} as const satisfies Record<string, unknown>;

/**
 * Create a JSON schema from a tool's parameters
 */
function createToolSchema(tool: FrontendTool<any>): Record<string, unknown> {
  if (!tool.parameters) {
    return { ...EMPTY_TOOL_SCHEMA };
  }

  const rawSchema = zodToJsonSchema(tool.parameters, {
    $refStrategy: "none",
  });

  if (!rawSchema || typeof rawSchema !== "object") {
    return { ...EMPTY_TOOL_SCHEMA };
  }

  const { $schema, ...schema } = rawSchema as Record<string, unknown>;

  if (typeof schema.type !== "string") {
    schema.type = "object";
  }
  if (typeof schema.properties !== "object" || schema.properties === null) {
    schema.properties = {};
  }

  stripAdditionalProperties(schema);
  return schema;
}

function stripAdditionalProperties(schema: unknown): void {
  if (!schema || typeof schema !== "object") {
    return;
  }

  if (Array.isArray(schema)) {
    schema.forEach(stripAdditionalProperties);
    return;
  }

  const record = schema as Record<string, unknown>;

  if (record.additionalProperties !== undefined) {
    delete record.additionalProperties;
  }

  for (const value of Object.values(record)) {
    stripAdditionalProperties(value);
  }
}
