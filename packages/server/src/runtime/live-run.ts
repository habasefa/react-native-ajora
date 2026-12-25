import {
  EventType,
  type AbstractAgent,
  type BaseEvent,
  type Interrupt,
  type RunAgentInput,
  type RunErrorEvent,
} from "@ag-ui/client";
import { finalize, type Observable } from "rxjs";
import { finalizeRunEvents } from "../conversation/finalize-events";
import { interruptsOf } from "../conversation/interrupts";
import { agentEventReader } from "../conversation/reasoning";
import { ReplayLog } from "./replay-log";

/** How long an aborted model call may take to wind down by itself. */
const ABORT_GRACE_MS = 2_000;

/** Why the server, not the user, cut a run short. */
export type Interruption = "lease_lost" | "shutdown";

const isTerminal = (event: BaseEvent) =>
  event.type === EventType.RUN_FINISHED || event.type === EventType.RUN_ERROR;

/**
 * One run in this process, from claim to finish. Everything that ends a run
 * works on its own instance, never on "whatever runs on this thread now".
 */
export class LiveRun {
  /** Everything the client was sent, except the terminal event. */
  readonly events: BaseEvent[] = [];
  /**
   * RUN_FINISHED or RUN_ERROR, held back until the run is saved and the
   * thread is free: the client may send its next message on seeing it, and
   * accepts nothing after it.
   */
  terminal?: BaseEvent;
  stopRequested = false;
  /** What the agent asks the user before it goes on. */
  interrupts: Interrupt[] = [];
  interruption?: Interruption;
  // `abortRun()` does nothing for agents that run in this process; they get
  // this signal through `bindRun` instead.
  readonly abortController = new AbortController();
  protected readonly stream = new ReplayLog();
  private settled = false;

  constructor(
    readonly threadId: string,
    readonly runId: string,
    /** User who started the run; nobody else may stop or join it. */
    readonly userId: string,
    readonly stateless: boolean,
    readonly agent: AbstractAgent,
  ) {}

  /** Everything the run has sent and will send. */
  events$(): Observable<BaseEvent> {
    return this.stream.asObservable();
  }

  /**
   * For whoever started the run. A stateless one cannot be joined or read
   * later, so it is stopped when they leave.
   */
  forCaller(): Observable<BaseEvent> {
    if (!this.stateless) return this.events$();
    return this.events$().pipe(
      finalize(() => {
        if (this.settled) return;
        this.stopRequested = true;
        this.abort();
      }),
    );
  }

  emit(event: BaseEvent): void {
    if (isTerminal(event)) {
      this.terminal ??= event;
      return;
    }
    this.events.push(event);
    this.stream.next(event);
  }

  abort(): void {
    this.abortController.abort();
    try {
      this.agent.abortRun();
    } catch (error) {
      console.error("[ajora] Agent failed to abort:", error);
    }
  }

  interrupt(reason: Interruption): void {
    this.interruption ??= reason;
    this.abort();
  }

  /**
   * Runs the agent, sending what it says. The start and the finish are not
   * the agent's to announce: the thread must be ready, and then free.
   */
  async answerWith({
    tools,
    context,
    forwardedProps,
    resume,
  }: RunAgentInput): Promise<void> {
    let listening = true;
    const read = agentEventReader();
    const onEvent = ({ event: original }: { event: BaseEvent }) => {
      const event = read(original);
      if (!event || !listening) return;
      const interrupts = interruptsOf(event);
      if (interrupts.length > 0) this.interrupts = interrupts;
      const isOurs =
        event.type === EventType.RUN_STARTED ||
        event.type === EventType.RUN_FINISHED;
      if (!isOurs) this.emit(event);
    };
    try {
      await this.waitFor(
        this.agent.runAgent(
          {
            runId: this.runId,
            tools,
            context,
            forwardedProps: forwardedProps as unknown,
            resume,
          },
          { onEvent },
        ),
      );
    } finally {
      listening = false;
    }
  }

  /** Waits for the agent, but not for one that ignores being aborted. */
  private async waitFor(work: Promise<unknown>): Promise<void> {
    const { signal } = this.abortController;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let onAbort = () => {};
    const abandoned = new Promise<void>((resolve) => {
      onAbort = () => {
        timer = setTimeout(resolve, ABORT_GRACE_MS);
      };
      if (signal.aborted) onAbort();
      else signal.addEventListener("abort", onAbort, { once: true });
    });
    try {
      await Promise.race([work, abandoned]);
    } finally {
      clearTimeout(timer);
      signal.removeEventListener("abort", onAbort);
    }
  }

  /** Closes open messages and tool calls and makes sure a terminal exists. */
  closeOpenEvents(stopRequested: boolean): void {
    const appended = finalizeRunEvents(
      this.terminal ? [...this.events, this.terminal] : [...this.events],
      { stopRequested },
    );
    for (const event of appended) {
      this.emit(
        event.type === EventType.RUN_FINISHED ? this.finishedEvent() : event,
      );
    }
  }

  fail(code: string, message: string): void {
    this.emit({ type: EventType.RUN_ERROR, code, message } as RunErrorEvent);
  }

  finishedEvent(): BaseEvent {
    return {
      type: EventType.RUN_FINISHED,
      threadId: this.threadId,
      runId: this.runId,
      ...(this.interrupts.length > 0 && !this.stopRequested
        ? { outcome: { type: "interrupt", interrupts: this.interrupts } }
        : {}),
    } as unknown as BaseEvent;
  }

  /** Sends the terminal event and closes the stream. Only the first call counts. */
  settle(): void {
    if (this.settled) return;
    this.settled = true;
    this.stream.next(this.terminal ?? incompleteRunError());
    this.stream.complete();
  }
}

export function incompleteRunError(
  message = "The answer ended before it was complete.",
): RunErrorEvent {
  return { type: EventType.RUN_ERROR, message, code: "INCOMPLETE_STREAM" };
}

/** The code is an HTTP status, so that apps treat it like a 503 response. */
export function shuttingDownError(): RunErrorEvent {
  return {
    type: EventType.RUN_ERROR,
    message: "The server is restarting. Please try again in a moment.",
    code: "503",
  };
}
