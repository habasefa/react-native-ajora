import { EventType, type BaseEvent } from "@ag-ui/client";
import { incompleteRunError, shuttingDownError } from "@ajora/server/runner";
import { Observable } from "rxjs";
import type { Db } from "./db";
import { readEvents } from "./event-log";
import { getRunState } from "./query";

const POLL_MS = 300;
/**
 * A run frees its thread before it says its last word. Without that word for
 * this long, or without the database, it will not come.
 */
const PATIENCE_MS = 10_000;

/** A run that another process is answering, read from the event log. */
export function followRemoteRun(
  db: Db,
  threadId: string,
  runId: string,
  /** Aborted when this process shuts down. */
  stopping: AbortSignal,
): Observable<BaseEvent> {
  return new Observable((subscriber) => {
    const end = (event: BaseEvent) => {
      subscriber.next(event);
      subscriber.complete();
    };
    const onStopping = () => end(shuttingDownError());
    stopping.addEventListener("abort", onStopping, { once: true });
    subscriber.add(() => stopping.removeEventListener("abort", onStopping));

    const follow = async () => {
      let seq = 0;
      let lastAlive = Date.now();
      while (!subscriber.closed) {
        try {
          // In this order: what a run said before it ended is in the log.
          const state = await getRunState(db, threadId);
          const logged = await readEvents(db, runId, seq);
          seq = logged.seq;
          for (const event of logged.events) {
            if (subscriber.closed) return;
            if (isTerminal(event)) return end(event);
            subscriber.next(event);
          }
          if (state.currentRunId === runId) {
            if (state.isRunning) lastAlive = Date.now();
            if (state.isAbandoned) return end(incompleteRunError());
          }
        } catch (error) {
          console.error("[ajora] Could not read the event log:", error);
        }
        if (Date.now() - lastAlive > PATIENCE_MS) {
          return end(incompleteRunError());
        }
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    };
    if (stopping.aborted) onStopping();
    else void follow();
  });
}

const isTerminal = ({ type }: BaseEvent) =>
  type === EventType.RUN_FINISHED || type === EventType.RUN_ERROR;
