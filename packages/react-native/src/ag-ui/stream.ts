import {
  EventType,
  runHttpRequest,
  transformHttpEventStream,
  type BaseEvent,
} from "@ag-ui/client";
import { concatMap, defer, Observable } from "rxjs";
import { AjoraError, readResponseError, streamingFetch } from "../shared";
import { withHeartbeatCheck } from "./heartbeat";
import { eventReader } from "./reader";

/** The events of one request, ready for AG-UI's client. See `openStream`. */
export function streamEvents(
  ...request: Parameters<typeof openStream>
): Observable<BaseEvent> {
  return defer(() => {
    const read = eventReader();
    return openStream(...request).pipe(concatMap((event) => read(event)));
  });
}

/**
 * Send an AG-UI request and stream its events, as the server wrote them. Every
 * request has to go through here: AG-UI's own `HttpAgent.run` cannot read a
 * streamed body in React Native.
 *
 * Every failure of the stream leaves here as an `AjoraError`.
 */
export function openStream(
  url: string,
  requestInit: RequestInit,
  signal: AbortSignal,
  { isRun, checkNow }: { isRun: boolean; checkNow?: Observable<void> },
): Observable<BaseEvent> {
  return new Observable((subscriber) => {
    // Detaching from a run, e.g. on a thread switch, only unsubscribes. The
    // request needs its own controller, or it would stay open until the server
    // answers.
    const request = new AbortController();
    const abort = () => request.abort();
    if (signal.aborted) abort();
    signal.addEventListener("abort", abort);

    let isAccepted = false;
    let hasEvents = false;
    let isRunOpen = false;
    let isRunOver = false;
    const responses = runHttpRequest(async () => {
      const init = { ...requestInit, signal: request.signal };
      const response = await streamingFetch(url, init);
      if (!response.ok) throw await readResponseError(response);
      if (typeof response.body?.getReader !== "function") {
        throw new AjoraError(
          "This runtime cannot stream a response: its body has no `getReader()`. " +
            "In React Native this needs `expo/fetch`, so check that `expo` is installed.",
          { kind: "configuration" },
        );
      }
      isAccepted = true;
      return withHeartbeatCheck(response, checkNow);
    });
    const events = transformHttpEventStream(responses).subscribe({
      next: (event) => {
        hasEvents = true;
        if (event.type === EventType.RUN_STARTED) {
          isRunOpen = true;
          isRunOver = false;
        } else if (
          event.type === EventType.RUN_FINISHED ||
          event.type === EventType.RUN_ERROR
        ) {
          isRunOpen = false;
          isRunOver = true;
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
        const isLost =
          isAccepted &&
          (failure.kind === "network" || failure.kind === "timeout");
        if (isLost && isRunOver) {
          // Everything had arrived, only the end of the response was missing.
          subscriber.complete();
          return;
        }
        subscriber.error(
          isLost ? AjoraError.from(failure, { kind: "interrupted" }) : failure,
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
