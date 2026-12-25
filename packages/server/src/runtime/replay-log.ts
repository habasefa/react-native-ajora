import { EventType, type BaseEvent } from "@ag-ui/client";
import { Observable, Subject } from "rxjs";

const DELTA_EVENTS: ReadonlySet<EventType> = new Set([
  EventType.TEXT_MESSAGE_CONTENT,
  EventType.TOOL_CALL_ARGS,
  EventType.REASONING_MESSAGE_CONTENT,
]);

type DeltaEvent = BaseEvent & {
  delta: string;
  messageId?: string;
  toolCallId?: string;
};

/** One event for two neighbouring deltas of one message, otherwise null. */
export function joinDelta(
  previous: BaseEvent | undefined,
  event: BaseEvent,
): BaseEvent | null {
  if (previous?.type !== event.type || !DELTA_EVENTS.has(event.type)) {
    return null;
  }
  const a = previous as DeltaEvent;
  const b = event as DeltaEvent;
  if (a.messageId !== b.messageId || a.toolCallId !== b.toolCallId) return null;
  return { ...a, delta: a.delta + b.delta } as DeltaEvent;
}

/**
 * A run's event stream. Live subscribers get each event as it was sent;
 * later ones first get everything so far, with neighbouring deltas of one
 * message joined, so the replay is complete and its size follows the length
 * of the answer rather than the number of tokens.
 */
export class ReplayLog {
  private readonly past: BaseEvent[] = [];
  private readonly live = new Subject<BaseEvent>();
  private ended = false;

  next(event: BaseEvent): void {
    if (this.ended) return;
    const joined = joinDelta(this.past.at(-1), event);
    if (joined) this.past[this.past.length - 1] = joined;
    else this.past.push(event);
    this.live.next(event);
  }

  error(error: unknown): void {
    this.ended = true;
    this.live.error(error);
  }

  complete(): void {
    this.ended = true;
    this.live.complete();
  }

  asObservable(): Observable<BaseEvent> {
    return new Observable((subscriber) => {
      // Synchronous up to the live subscription, so nothing falls between.
      for (const event of [...this.past]) subscriber.next(event);
      return this.live.subscribe(subscriber);
    });
  }
}
