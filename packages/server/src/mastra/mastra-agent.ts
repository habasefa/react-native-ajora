import {
  AbstractAgent,
  EventType,
  randomUUID,
  type AgentConfig,
  type BaseEvent,
  type Interrupt,
  type ResumeEntry,
  type RunAgentInput,
} from "@ag-ui/client";
import { RequestContext } from "@mastra/core/request-context";
import { Observable } from "rxjs";
import { isMediaResult } from "../conversation/content";
import {
  ImageInputError,
  loadImage,
  type ImagePolicy,
} from "../conversation/images";
import type { RunBinding, ServerAgent } from "../runtime/server-agent";
import { toModelMessages, type ModelMessage } from "./model-messages";
import { createToolBudgetPrepareStep, DEFAULT_MAX_STEPS } from "./tool-budget";

/** A value, or a function that picks it for a run from what hooks have set. */
type PerRun<T> =
  | T
  | ((run: { requestContext: RequestContext<unknown> }) => T | undefined);

/**
 * What is used of a Mastra agent: a local `Agent`, or one of a `MastraClient`.
 * Written out here so that any Mastra 1.x fits.
 */
export interface MastraLikeAgent {
  /* eslint-disable @typescript-eslint/no-explicit-any */
  stream: (...args: any[]) => Promise<unknown>;
  /** These continue a run that waits for the user. */
  resumeStream?: (...args: any[]) => Promise<unknown>;
  approveToolCall?: (...args: any[]) => Promise<unknown>;
  declineToolCall?: (...args: any[]) => Promise<unknown>;
  getMastraInstance?: () => any;
  /* eslint-enable @typescript-eslint/no-explicit-any */
}

export interface MastraAgentConfig extends AgentConfig {
  agent: MastraLikeAgent;
  /** Whose memory a Mastra agent with its own memory uses; else the thread. */
  resourceId?: string;
  /** Copied for every run. */
  requestContext?: RequestContext<unknown>;
  /** Required to accept images by URL; see `ImagePolicy`. */
  images?: Pick<ImagePolicy, "isStorageUrl">;
  /** Model calls per answer. The last one gets no tools, so it must answer. */
  maxSteps?: PerRun<number>;
  /** Stop offering tools after this many steps; `maxSteps - 1` by default. */
  maxToolSteps?: PerRun<number>;
  /** Passed to the model with every call, for example `maxOutputTokens`. */
  modelSettings?: Record<string, unknown>;
  /** Also send what the model was thinking, when its provider says so. */
  sendReasoning?: boolean;
  /**
   * Also send what subagents say and do while they work. Without it, the app
   * sees a tool call and its result.
   */
  sendSubagents?: boolean;
}

interface StreamPart {
  type: string;
  runId?: string;
  /** `AGENT` when an agent sent it. */
  from?: string;
  payload: {
    id?: string;
    text?: string;
    toolCallId: string;
    toolName: string;
    args?: unknown;
    result?: unknown;
    error?: unknown;
    /** A part of a subagent's own stream. */
    output?: unknown;
    suspendPayload?: unknown;
    /** JSON Schema, as JSON. */
    resumeSchema?: string;
  };
}

interface MastraWithStorage {
  getStorage?: () =>
    | {
        getStore?: (name: "workflows") => Promise<
          | {
              loadWorkflowSnapshot: (run: {
                workflowName: string;
                runId: string;
              }) => Promise<unknown>;
            }
          | undefined
        >;
      }
    | undefined;
}

interface MastraStream {
  /** Of an agent in this process. */
  fullStream?: AsyncIterable<StreamPart>;
  /** Of an agent behind HTTP. */
  processDataStream?: (options: {
    onChunk: (part: StreamPart) => Promise<void>;
  }) => Promise<void>;
}

/** Runs a Mastra agent as an AG-UI agent. */
export class MastraAgent extends AbstractAgent implements ServerAgent {
  readonly requestContext = new RequestContext<unknown>();
  private binding?: RunBinding;

  constructor(private readonly options: MastraAgentConfig) {
    super(options);
    for (const [key, value] of options.requestContext?.entries() ?? []) {
      this.requestContext.set(String(key), value);
    }
  }

  /**
   * Each run gets its own copy, and its own context: it holds the user. A
   * subclass keeps its type, so its constructor must take the same options.
   */
  override clone(): this {
    const Agent = this.constructor as new (options: MastraAgentConfig) => this;
    return new Agent(this.options);
  }

  bindRun(binding: RunBinding): void {
    this.binding = binding;
    for (const [key, value] of binding.context) {
      this.requestContext.set(key, value);
    }
  }

  override run(input: RunAgentInput): Observable<BaseEvent> {
    const { threadId, runId } = input;
    return new Observable((subscriber) => {
      const emit = (event: BaseEvent) => subscriber.next(event);
      emit({ type: EventType.RUN_STARTED, threadId, runId });
      this.answer(input, emit).then(
        (interrupts) => {
          const outcome =
            interrupts.length > 0
              ? { outcome: { type: "interrupt", interrupts } }
              : {};
          emit({ type: EventType.RUN_FINISHED, threadId, runId, ...outcome });
          subscriber.complete();
        },
        (error) => subscriber.error(error),
      );
    });
  }

  private async answer(
    input: RunAgentInput,
    emit: (event: BaseEvent) => void,
  ): Promise<Interrupt[]> {
    const { threadId, runId, messages, tools = [], context } = input;
    const { signal, clientToolsOnly } = this.binding ?? {};
    const isStopped = () => signal?.aborted === true;
    const { agent, modelSettings, resourceId = threadId } = this.options;
    const translator = new Translator(emit, this.options, runId);

    try {
      const converted = toModelMessages(messages);
      // The run's events keep the URL; only the model gets the bytes.
      await this.loadImages(converted, signal);

      this.requestContext.set("ag-ui", { context });
      const clientTools = Object.fromEntries(
        tools.map(({ name, description, parameters }) => [
          name,
          { id: name, description, inputSchema: parameters as unknown },
        ]),
      );
      const maxSteps =
        this.forThisRun(this.options.maxSteps) ?? DEFAULT_MAX_STEPS;
      const maxToolSteps = this.forThisRun(this.options.maxToolSteps);
      const options = {
        memory: { thread: threadId, resource: resourceId },
        runId,
        clientTools,
        requestContext: this.requestContext,
        abortSignal: signal,
        maxSteps,
        ...(modelSettings ? { modelSettings } : {}),
        prepareStep: createToolBudgetPrepareStep(maxSteps, maxToolSteps),
        ...(clientToolsOnly ? { activeTools: Object.keys(clientTools) } : {}),
      };

      const { resume = [] } = input;
      // Mastra asks one thing at a time, so each answer may bring the next.
      for (const answer of resume) {
        if (isStopped()) break;
        translator.interrupts = [];
        await this.assertKept(answer.interruptId);
        const stream = await this.resume(answer, options, translator);
        if (stream) await readStream(stream, translator, isStopped);
      }
      if (resume.length === 0) {
        const stream = await ("getMemory" in agent
          ? agent.stream(converted, options)
          : agent.stream({ ...options, messages: converted }));
        await readStream(stream as MastraStream, translator, isStopped);
      }
      for (const { id } of translator.interrupts) await this.assertKept(id);
    } catch (error) {
      // Being stopped is a normal end; the runner knows why.
      if (!isStopped()) throw toError(error);
    }
    translator.close();
    return isStopped() ? [] : translator.interrupts;
  }

  /** Continues a run with the user's answer. No stream when there is none. */
  private resume(
    { interruptId, status, payload }: ResumeEntry,
    options: Record<string, unknown>,
    translator: Translator,
  ): Promise<MastraStream> | undefined {
    const { kind, runId, toolCallId } = readInterruptId(interruptId);
    const { agent } = this.options;
    const target = { ...options, runId, toolCallId };
    const call = (method: "approveToolCall" | "declineToolCall") => {
      if (!agent[method]) throw cannotResume();
      return agent[method](target) as Promise<MastraStream>;
    };
    if (kind === "approval") {
      const approved = status === "resolved" && isApproval(payload);
      return call(approved ? "approveToolCall" : "declineToolCall");
    }
    if (status === "cancelled") {
      translator.cancelTool(toolCallId);
      return undefined;
    }
    if (!agent.resumeStream) throw cannotResume();
    return agent.resumeStream(payload ?? {}, target) as Promise<MastraStream>;
  }

  /**
   * Fails unless Mastra has kept the run. Some versions would otherwise wait
   * for it forever.
   */
  private async assertKept(interruptId: string): Promise<void> {
    const { agent } = this.options;
    // An agent behind HTTP has its storage there.
    if (!agent.getMastraInstance) return;
    const mastra = agent.getMastraInstance() as MastraWithStorage | undefined;
    const workflows = await mastra?.getStorage?.()?.getStore?.("workflows");
    const { runId } = readInterruptId(interruptId);
    const run = { workflowName: "agentic-loop", runId };
    if (!(await workflows?.loadWorkflowSnapshot(run))) throw cannotResume();
  }

  private forThisRun<T extends number>(
    option: PerRun<T> | undefined,
  ): T | undefined {
    if (typeof option !== "function") return option;
    return option({ requestContext: this.requestContext });
  }

  private async loadImages(
    messages: ModelMessage[],
    signal?: AbortSignal,
  ): Promise<void> {
    for (const { role, content } of messages) {
      if (role !== "user" || typeof content === "string") continue;
      for (const part of content) {
        if (part.type === "image" && part.image instanceof URL) {
          part.image = await loadImage(part.image, this.options.images, signal);
        } else if (part.type === "file" && part.data instanceof URL) {
          // The model library would download it from inside this network.
          throw new ImageInputError("Only images can be sent by URL.");
        }
      }
    }
  }
}

const cannotResume = () =>
  new Error(
    "A tool that waits for the user needs its Mastra agent registered with a `Mastra` instance whose storage has kept the run.",
  );

async function readStream(
  { fullStream, processDataStream }: MastraStream,
  translator: Translator,
  isStopped: () => boolean,
): Promise<void> {
  if (fullStream) {
    for await (const part of fullStream) {
      if (isStopped()) break;
      translator.read(part);
    }
    return;
  }
  if (!processDataStream) throw new Error("The Mastra agent sent no stream");
  // An error thrown inside `onChunk` does not reliably come out again.
  let failure: Error | undefined;
  await processDataStream({
    onChunk: (part) => {
      try {
        if (!failure && !isStopped()) translator.read(part);
      } catch (error) {
        failure = toError(error);
      }
      return Promise.resolve();
    },
  });
  if (failure) throw failure;
}

type InterruptKind = "approval" | "input";

/** Names the call that Mastra keeps, which can be of an earlier run. */
const interruptIdOf = (
  kind: InterruptKind,
  runId: string,
  toolCallId: string,
  /** A call can ask again, which is another question. */
  askedBy: string,
) => [kind, runId, toolCallId, askedBy].map(encodeURIComponent).join(":");

function readInterruptId(id: string) {
  const [kind, runId, toolCallId] = id.split(":").map(decodeURIComponent);
  return { kind: kind as InterruptKind, runId, toolCallId };
}

/** Only a clear yes is one. */
const isApproval = (payload: unknown): boolean =>
  payload === true ||
  (payload as { approved?: unknown } | null | undefined)?.approved === true;

/** Mastra gives an agent its subagents as tools with this in front. */
const AGENT_TOOL = "agent-";

interface Subagent {
  runId: string;
  /** Only when the app is to see what it does. */
  lane?: Translator;
  asked?: StreamPart["payload"];
  hasFailed?: boolean;
}

function parseSchema(json = ""): Record<string, unknown> | undefined {
  try {
    return JSON.parse(json) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

/** Turns the parts of a Mastra stream into AG-UI events. */
class Translator {
  /** Mastra uses one id for a whole answer; each message here gets its own. */
  private messageId = randomUUID();
  private isWriting = false;
  private hasCalledTool = false;
  private reasoningId?: string;
  interrupts: Interrupt[] = [];
  /** By the tool call that started them. */
  private readonly subagents = new Map<string, Subagent>();

  constructor(
    private readonly emit: (event: BaseEvent) => void,
    private readonly options: Pick<
      MastraAgentConfig,
      "sendReasoning" | "sendSubagents"
    >,
    private readonly runId: string,
    private readonly subagentRunId?: string,
  ) {}

  read(part: StreamPart): void {
    const { type, payload } = part;
    switch (type) {
      case "text-delta":
        this.write(payload.text ?? "");
        break;
      case "reasoning-delta":
        if (this.options.sendReasoning) this.think(payload.text ?? "");
        break;
      case "reasoning-end":
        this.closeReasoning();
        break;
      case "tool-call":
        this.callTool(payload);
        break;
      case "tool-result":
        // How earlier 1.x versions report a tool that threw.
        if (payload.result instanceof Error) {
          this.failTool(payload, payload.result);
        } else {
          this.answerTool(payload.toolCallId, payload.result ?? null);
        }
        break;
      case "tool-error":
        this.failTool(payload, payload.error);
        break;
      case "tool-output-denied":
        this.answerTool(payload.toolCallId, "The user declined this.");
        break;
      case "tool-call-approval":
        this.ask("approval", part);
        break;
      case "tool-call-suspended":
        this.ask("input", part);
        break;
      case "tool-output":
        this.readSubagent(payload);
        break;
      case "error":
        throw toError(payload.error);
    }
  }

  close(): void {
    this.closeReasoning();
    this.closeText();
  }

  cancelTool(toolCallId: string): void {
    this.answerTool(toolCallId, { cancelled: true });
  }

  /** Ends the answer until the user has said whether, or how, to go on. */
  private ask(kind: InterruptKind, { runId = "", payload }: StreamPart): void {
    const { toolCallId, suspendPayload, resumeSchema } = payload;
    const subagent = this.subagents.get(toolCallId);
    // What a subagent wants to do says more than that there is one.
    const { toolName, args } = subagent?.asked ?? payload;
    const id = interruptIdOf(kind, runId, toolCallId, this.runId);
    this.close();
    if (subagent?.lane) {
      subagent.lane.close();
      this.emit({
        type: EventType.SUBAGENT_FINISHED,
        subagentRunId: subagent.runId,
        outcome: { type: "suspended", interruptIds: [id] },
      });
      this.subagents.delete(toolCallId);
    }
    this.interrupts.push({
      id,
      reason: kind === "approval" ? "tool_approval" : "input_required",
      toolCallId,
      responseSchema: parseSchema(resumeSchema),
      metadata: {
        toolName,
        args: args ?? {},
        ...(suspendPayload === undefined ? {} : { details: suspendPayload }),
      },
    });
  }

  private readSubagent({
    output,
    toolCallId,
    toolName,
  }: StreamPart["payload"]) {
    const part = output as StreamPart | undefined;
    const isAgent = part?.from === "AGENT" && toolName.startsWith(AGENT_TOOL);
    if (!isAgent || !part.runId) return;
    let subagent = this.subagents.get(toolCallId);
    if (!subagent) {
      subagent = { runId: part.runId };
      this.subagents.set(toolCallId, subagent);
      if (this.options.sendSubagents) {
        subagent.lane = this.openLane(part.runId, toolCallId, toolName);
      }
    }
    switch (part.type) {
      case "tool-call-approval":
      case "tool-call-suspended":
        // Its own agent asks on its behalf, right after this.
        subagent.asked = part.payload;
        break;
      case "error":
        subagent.hasFailed = true;
        break;
      default:
        subagent.lane?.read(part);
    }
  }

  private openLane(runId: string, parentToolCallId: string, toolName: string) {
    this.emit({
      type: EventType.SUBAGENT_STARTED,
      subagentRunId: runId,
      name: toolName.slice(AGENT_TOOL.length),
      parentToolCallId,
      ...(this.subagentRunId
        ? { parentSubagentRunId: this.subagentRunId }
        : {}),
    });
    const send = (event: BaseEvent) =>
      this.emit({ subagentRunId: runId, ...event });
    return new Translator(send, this.options, this.runId, runId);
  }

  /** The call that started a subagent has its result, so it is done. */
  private closeSubagent(toolCallId: string, hasFailed: boolean): void {
    const subagent = this.subagents.get(toolCallId);
    if (!subagent) return;
    this.subagents.delete(toolCallId);
    if (!subagent.lane) return;
    subagent.lane.close();
    const { runId: subagentRunId } = subagent;
    this.emit(
      hasFailed || subagent.hasFailed
        ? {
            type: EventType.SUBAGENT_ERROR,
            subagentRunId,
            message: "The subagent failed.",
          }
        : { type: EventType.SUBAGENT_FINISHED, subagentRunId },
    );
  }

  private write(delta: string): void {
    if (!delta) return;
    this.closeReasoning();
    // Text after a tool call is a new message, or the app would show it above
    // the tool's result.
    if (this.hasCalledTool) {
      this.messageId = randomUUID();
      this.hasCalledTool = false;
    }
    const { messageId } = this;
    if (!this.isWriting) {
      this.isWriting = true;
      this.emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant",
      });
    }
    this.emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta });
  }

  private callTool({ toolCallId, toolName, args }: StreamPart["payload"]) {
    this.close();
    this.hasCalledTool = true;
    this.emit({
      type: EventType.TOOL_CALL_START,
      parentMessageId: this.messageId,
      toolCallId,
      toolCallName: toolName,
    });
    const delta = JSON.stringify(args ?? {});
    this.emit({ type: EventType.TOOL_CALL_ARGS, toolCallId, delta });
    this.emit({ type: EventType.TOOL_CALL_END, toolCallId });
  }

  private answerTool(
    toolCallId: string,
    result: unknown,
    hasFailed = false,
  ): void {
    this.closeSubagent(toolCallId, hasFailed);
    this.emit({
      type: EventType.TOOL_CALL_RESULT,
      messageId: randomUUID(),
      toolCallId,
      role: "tool",
      content: isMediaResult(result) ? result : JSON.stringify(result),
    });
  }

  private failTool(
    { toolCallId, toolName }: StreamPart["payload"],
    cause: unknown,
  ): void {
    // The cause may name hosts or keys, so it is not for the app.
    console.error(`[ajora] Tool ${toolName} failed:`, cause);
    this.answerTool(toolCallId, { error: "The tool failed." }, true);
  }

  private think(delta: string): void {
    if (!delta) return;
    if (!this.reasoningId) {
      this.closeText();
      this.reasoningId = randomUUID();
      const messageId = this.reasoningId;
      this.emit({ type: EventType.REASONING_START, messageId });
      this.emit({
        type: EventType.REASONING_MESSAGE_START,
        messageId,
        role: "reasoning",
      });
    }
    const messageId = this.reasoningId;
    this.emit({ type: EventType.REASONING_MESSAGE_CONTENT, messageId, delta });
  }

  private closeReasoning(): void {
    const messageId = this.reasoningId;
    if (!messageId) return;
    this.reasoningId = undefined;
    this.emit({ type: EventType.REASONING_MESSAGE_END, messageId });
    this.emit({ type: EventType.REASONING_END, messageId });
  }

  private closeText(): void {
    if (!this.isWriting) return;
    this.isWriting = false;
    const { messageId } = this;
    this.emit({ type: EventType.TEXT_MESSAGE_END, messageId });
    // A message cannot be opened twice.
    this.hasCalledTool = true;
  }
}

function toError(cause: unknown): Error {
  if (cause instanceof Error) return cause;
  const message =
    typeof cause === "string"
      ? cause
      : (cause as { message?: string } | undefined)?.message;
  return new Error(message ?? "The agent stream failed", { cause });
}
