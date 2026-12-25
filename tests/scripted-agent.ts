import {
  AbstractAgent,
  EventType,
  type BaseEvent,
  type Interrupt,
  type ResumeEntry,
  type RunAgentInput,
} from "@ag-ui/client";
import type { AgentRunner, RunBinding, ServerAgent } from "@ajora/server";
import { Observable, Subject } from "rxjs";

export type Emit = (
  event: { type: EventType } & Record<string, unknown>,
) => void;

/** Ends a script with a question to the user. */
export const asking = (...interrupts: Interrupt[]) => ({
  outcome: { type: "interrupt", interrupts },
});

/** Says what the test tells it to, and records what it was given. */
export class ScriptedAgent extends AbstractAgent implements ServerAgent {
  binding?: RunBinding;
  input?: RunAgentInput;

  constructor(
    private readonly script: (
      emit: Emit,
      signal: AbortSignal,
    ) => Promise<unknown> | unknown,
  ) {
    super();
  }
  bindRun(binding: RunBinding) {
    this.binding = binding;
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    this.input = input;
    const { threadId, runId } = input;
    return new Observable((subscriber) => {
      const emit: Emit = (event) => subscriber.next(event as never);
      emit({ type: EventType.RUN_STARTED, threadId, runId });
      Promise.resolve(this.script(emit, this.binding!.signal)).then(
        (result) => {
          const ending = (result ?? {}) as object;
          emit({ type: EventType.RUN_FINISHED, threadId, runId, ...ending });
          subscriber.complete();
        },
        (error) => subscriber.error(error),
      );
    });
  }
}

export const say = (emit: Emit, messageId: string, ...deltas: string[]) => {
  emit({ type: EventType.TEXT_MESSAGE_START, messageId, role: "assistant" });
  for (const delta of deltas) {
    emit({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta });
  }
  emit({ type: EventType.TEXT_MESSAGE_END, messageId });
};

export const text = (events: BaseEvent[]) =>
  events
    .map((event) =>
      event.type === EventType.TEXT_MESSAGE_CONTENT
        ? (event as BaseEvent & { delta: string }).delta
        : "",
    )
    .join("");

export const types = (events: BaseEvent[]) => events.map(({ type }) => type);

/** Collects a stream from now on. */
export function collect(stream: Observable<BaseEvent>) {
  const events: BaseEvent[] = [];
  const changed = new Subject<void>();
  const done = new Promise<BaseEvent[]>((resolve, reject) => {
    stream.subscribe({
      next: (event) => {
        events.push(event);
        changed.next();
      },
      error: reject,
      complete: () => resolve(events),
    });
  });
  return { events, done };
}

export async function until(
  condition: () => boolean | Promise<boolean>,
  what: string,
) {
  const end = Date.now() + 8_000;
  while (!(await condition())) {
    if (Date.now() > end) throw new Error(`Timed out waiting for ${what}`);
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

export interface Turn {
  threadId?: string;
  runId: string;
  userId?: string;
  /** The client's messages; by default one question. */
  messages?: RunAgentInput["messages"];
  tools?: RunAgentInput["tools"];
  stateless?: boolean;
  resume?: ResumeEntry[];
}

/** Starts a run whose agent follows the script. */
export async function start(
  runner: AgentRunner,
  script: ConstructorParameters<typeof ScriptedAgent>[0],
  {
    threadId = "t",
    runId,
    userId = "7",
    messages = [{ id: `u-${runId}`, role: "user", content: "Hi" }],
    tools = [],
    stateless = false,
    resume,
  }: Turn,
) {
  const agent = new ScriptedAgent(script);
  const input: RunAgentInput = {
    threadId,
    runId,
    messages,
    tools,
    context: [],
    forwardedProps: { stateless },
    resume,
  };
  // What the handler does with a clone.
  agent.threadId = threadId;
  agent.setMessages(messages);
  const user = { id: userId };
  const request = { agentId: "a", threadId, user, agent, input };
  return { agent, ...collect(await runner.run(request)) };
}

/** A whole turn: the question `u-<runId>` and the answer `a-<runId>`. */
export async function answer(
  runner: AgentRunner,
  turn: Turn,
  words = `Answer ${turn.runId}`,
) {
  const run = await start(
    runner,
    (emit) => say(emit, `a-${turn.runId}`, words),
    turn,
  );
  await run.done;
  return run;
}

/** Says something and keeps going until it is aborted. */
export const talkUntilStopped =
  (words: string) => (emit: Emit, signal: AbortSignal) => {
    emit({
      type: EventType.TEXT_MESSAGE_START,
      messageId: "a",
      role: "assistant",
    });
    emit({
      type: EventType.TEXT_MESSAGE_CONTENT,
      messageId: "a",
      delta: words,
    });
    return new Promise<void>((resolve) => {
      if (signal.aborted) return resolve();
      signal.addEventListener("abort", () => resolve(), { once: true });
    });
  };
