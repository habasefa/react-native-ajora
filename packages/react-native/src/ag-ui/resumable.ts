import {
  EventType,
  type BaseEvent,
  type Interrupt,
  type Message,
  type MessagesSnapshotEvent,
} from "@ag-ui/client";
import { Observable, Subscription } from "rxjs";
import { AjoraError, backoff } from "../shared";
import { eventReader } from "./reader";
import { OpenParts, ReceivedEvents } from "./replay";

/** With pauses of at most 5 s, this gives up after a minute and a half. */
const MAX_ATTEMPTS = 20;
/** A server that still has the run sends its first event at once. */
const FIRST_EVENT_TIMEOUT_MS = 15_000;

export interface ResumableRun {
  /** The run's events as the server sends them, from `openStream`. */
  events: Observable<BaseEvent>;
  threadId: string;
  /** Not known when joining whatever runs on the thread. */
  runId?: string;
  /** The user's stop: ends the stream without an error. */
  signal: AbortSignal;
  /** Sends the thread's live run again, from its first event on. */
  rejoin: () => Observable<BaseEvent>;
  /**
   * For a run that ended meanwhile: the messages of the chat with its answer
   * and what it waits for, or null if there is no answer. `received` has the ids of the messages that
   * arrived in part.
   */
  loadAnswer: (
    received: ReadonlySet<string>,
    signal: AbortSignal,
  ) => Promise<{ messages: Message[]; interrupts?: Interrupt[] } | null>;
  /** Emits when it makes sense to try again right now. */
  retryNow: Observable<void>;
  onReconnecting: (isReconnecting: boolean) => void;
}

/**
 * The events of a run as one uninterrupted stream. When the connection breaks,
 * this joins the run again and goes on from the character where it stopped, or
 * takes the answer from the history if the run ended meanwhile. The agent is
 * never asked twice.
 *
 * When all of that fails, the stream fails with the error that broke it.
 */
export function resumableEvents(run: ResumableRun): Observable<BaseEvent> {
  return new Observable((subscriber) => {
    const received = new ReceivedEvents();
    const parts = new OpenParts();
    const read = eventReader();
    const historyRequest = new AbortController();
    let { runId } = run;
    let hasStarted = false;
    let lostBy: AjoraError | undefined;
    let failedAttempts = 0;
    /** The connection or the pause before the next one, whichever it is. */
    let current = new Subscription();
    let isPausing = false;

    const send = (event: BaseEvent) => {
      if (event.type === EventType.RUN_STARTED) hasStarted = true;
      parts.add(event);
      subscriber.next(event);
    };

    const replaceCurrent = () => {
      current.unsubscribe();
      isPausing = false;
      current = new Subscription();
      return current;
    };

    const pauseAndRejoin = () => {
      const pause = replaceCurrent();
      isPausing = true;
      const timer = setTimeout(rejoin, backoff(failedAttempts));
      pause.add(() => clearTimeout(timer));
    };

    const onAttemptFailed = (error: AjoraError) => {
      run.onReconnecting(true);
      failedAttempts += 1;
      if (error.isRetryable && failedAttempts < MAX_ATTEMPTS) {
        pauseAndRejoin();
      } else {
        const isSignedOut =
          error.kind === "unauthorized" || error.kind === "forbidden";
        subscriber.error(isSignedOut ? error : lostBy);
      }
    };

    const rejoin = () => {
      const attempt = replaceCurrent();
      const newPartOf = received.replay();
      let hasAnswered = false;
      const timer = setTimeout(() => {
        attempt.unsubscribe();
        onAttemptFailed(
          new AjoraError("The server did not send the run again in time", {
            kind: "timeout",
          }),
        );
      }, FIRST_EVENT_TIMEOUT_MS);
      attempt.add(() => clearTimeout(timer));
      attempt.add(
        run.rejoin().subscribe({
          next: (event) => {
            if (attempt.closed) return;
            if (!hasAnswered) {
              hasAnswered = true;
              clearTimeout(timer);
              if (runId !== undefined && event.runId !== runId) {
                // Ours has ended: nothing runs anymore, or a later run does.
                void finishFromHistory();
                return;
              }
              run.onReconnecting(false);
            }
            let news: BaseEvent | null;
            try {
              news = newPartOf(event);
            } catch {
              attempt.unsubscribe();
              subscriber.error(lostBy);
              return;
            }
            if (!news) return;
            failedAttempts = 0;
            read(news).forEach(send);
          },
          error: (cause) => {
            if (attempt.closed) return;
            const error = AjoraError.from(cause);
            // A server that cannot send a run again may still have a history.
            if (error.kind === "not_found") void finishFromHistory();
            else onAttemptFailed(error);
          },
          complete: () => {
            if (attempt.closed) return;
            if (hasAnswered) subscriber.complete();
            else void finishFromHistory();
          },
        }),
      );
    };

    const finishFromHistory = async () => {
      replaceCurrent();
      let answer: Awaited<ReturnType<typeof run.loadAnswer>>;
      try {
        answer = await run.loadAnswer(
          parts.messageIds,
          historyRequest.signal,
        );
      } catch (error) {
        if (!subscriber.closed) onAttemptFailed(AjoraError.from(error));
        return;
      }
      if (subscriber.closed) return;
      if (!answer) {
        subscriber.error(lostBy);
        return;
      }
      const { messages, interrupts } = answer;
      const { threadId } = run;
      const ofRun = (type: EventType) =>
        ({ type, threadId, runId }) as BaseEvent;
      if (!hasStarted) send(ofRun(EventType.RUN_STARTED));
      parts.close().forEach(send);
      const snapshot = { type: EventType.MESSAGES_SNAPSHOT, messages };
      send(snapshot as MessagesSnapshotEvent);
      send({
        ...ofRun(EventType.RUN_FINISHED),
        ...(interrupts?.length
          ? { outcome: { type: "interrupt", interrupts } }
          : {}),
      });
      subscriber.complete();
    };

    const onStop = () => subscriber.complete();
    run.signal.addEventListener("abort", onStop);
    const retries = run.retryNow.subscribe(() => {
      if (isPausing) rejoin();
    });
    subscriber.add(() => {
      run.signal.removeEventListener("abort", onStop);
      retries.unsubscribe();
      current.unsubscribe();
      historyRequest.abort();
      run.onReconnecting(false);
    });

    current.add(
      run.events.subscribe({
        next: (event) => {
          if (event.type === EventType.RUN_STARTED) {
            runId = event.runId as string;
          }
          received.add(event);
          read(event).forEach(send);
        },
        error: (error: AjoraError) => {
          if (error.kind !== "interrupted") {
            subscriber.error(error);
            return;
          }
          lostBy = error;
          run.onReconnecting(true);
          pauseAndRejoin();
        },
        complete: () => subscriber.complete(),
      }),
    );
  });
}
