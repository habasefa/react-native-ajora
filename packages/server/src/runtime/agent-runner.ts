import type {
  AbstractAgent,
  BaseEvent,
  Interrupt,
  Message,
  RunAgentInput,
} from "@ag-ui/client";
import type { Observable } from "rxjs";
import type { AjoraUser } from "./auth";

export interface CallerRequest {
  threadId: string;
  /** Already signed in. The runner checks that the thread is theirs. */
  user: AjoraUser;
  /** `Authorization` and `x-*` headers, for hooks and tools. */
  headers?: Record<string, string>;
}

export interface AgentRunnerRunRequest extends CallerRequest {
  agentId: string;
  /** A clone for this run only. */
  agent: AbstractAgent;
  input: RunAgentInput;
}

export type AgentRunnerConnectRequest = CallerRequest;
export type AgentRunnerStopRequest = CallerRequest;

export interface AgentRunnerGetHistoryRequest extends CallerRequest {
  /** Returns messages that come before this one. */
  beforeMessageId?: string;
  limit?: number;
}

export interface AgentRunnerGetHistoryResponse {
  /** Oldest first. */
  messages: Message[];
  hasMore: boolean;
  /** Pass as `beforeMessageId` to load the page before this one. */
  oldestMessageId: string | null;
  /** What the agent still waits for. Only with the latest messages. */
  interrupts?: Interrupt[];
}

/** What a thread is called until it gets a title. */
export const UNTITLED = "New Chat";

export interface Thread {
  id: string;
  title: string;
  createdAt: Date;
  /** When the user last wrote in it. */
  updatedAt: Date;
  /** The app's own details, such as a subject or a folder. */
  metadata: Record<string, unknown>;
}

export interface ListThreadsRequest extends Omit<CallerRequest, "threadId"> {
  /** `nextCursor` of the page before. */
  cursor?: string;
  limit?: number;
}

export interface ThreadPage {
  /** Last used first. */
  threads: Thread[];
  /** Null on the last page. */
  nextCursor: string | null;
}

export interface CreateThreadRequest extends CallerRequest {
  title?: string;
  metadata?: Record<string, unknown>;
}

export interface UpdateThreadRequest extends CallerRequest {
  title?: string;
  /** Added to what is stored; a key that is there already is replaced. */
  metadata?: Record<string, unknown>;
}

/**
 * Runs agents and keeps their chats. `run`, `connect`, `stop`, `getHistory`
 * and `createThread` reject with `forbidden()` when the thread belongs to
 * someone else; the methods that need an existing thread reject with
 * `threadNotFound()`, whoever it belongs to.
 */
export abstract class AgentRunner {
  /**
   * Resolves once the run holds its thread, with everything it sends. The run
   * goes on when nobody is listening.
   */
  abstract run(request: AgentRunnerRunRequest): Promise<Observable<BaseEvent>>;
  /** What is being answered on the thread. Empty when nothing is. */
  abstract connect(
    request: AgentRunnerConnectRequest,
  ): Promise<Observable<BaseEvent>>;
  /** False when nothing was running. */
  abstract stop(request: AgentRunnerStopRequest): Promise<boolean>;
  abstract getHistory(
    request: AgentRunnerGetHistoryRequest,
  ): Promise<AgentRunnerGetHistoryResponse>;
  abstract isRunning(request: { threadId: string }): Promise<boolean>;

  /** The user's threads, without those that nobody has written in or named. */
  abstract listThreads(request: ListThreadsRequest): Promise<ThreadPage>;
  /** Returns the thread as it is when the user already has it. */
  abstract createThread(request: CreateThreadRequest): Promise<Thread>;
  abstract getThread(request: CallerRequest): Promise<Thread>;
  abstract updateThread(request: UpdateThreadRequest): Promise<Thread>;
  /** Stops the run and removes everything that was said. */
  abstract deleteThread(request: CallerRequest): Promise<void>;

  /** Ends live runs and releases connections. */
  async shutdown(): Promise<void> {}
}

export const MAX_PAGE_SIZE = 200;

export const pageSize = (limit = 50) =>
  Math.min(Math.max(limit, 1), MAX_PAGE_SIZE);

export function pageOfMessages(
  all: Message[],
  { beforeMessageId, limit }: AgentRunnerGetHistoryRequest,
): AgentRunnerGetHistoryResponse {
  const end = beforeMessageId
    ? all.findIndex((message) => message.id === beforeMessageId)
    : all.length;
  // The message is gone; an empty page makes the client stop asking.
  if (end === -1)
    return { messages: [], hasMore: false, oldestMessageId: null };
  const start = Math.max(0, end - pageSize(limit));
  const messages = all.slice(start, end);
  return {
    messages,
    hasMore: start > 0,
    oldestMessageId: messages[0]?.id ?? null,
  };
}
