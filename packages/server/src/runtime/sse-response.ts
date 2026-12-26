import type { Observable, Subscription } from "rxjs";
import { EventType, type BaseEvent } from "@ag-ui/client";

/** SSE comment heartbeat interval (15 s keeps most proxies alive). */
const HEARTBEAT_INTERVAL_MS = 15_000;

/** SSE comment line used as a keep-alive ping. */
const TEXT_ENCODER = new TextEncoder();
const HEARTBEAT_PAYLOAD = TEXT_ENCODER.encode(": heartbeat\n\n");

/**
 * Pipe an RxJS Observable of AG-UI events into an SSE Response.
 *
 * Features:
 * - Periodic heartbeat comments to prevent proxy/LB idle-timeouts.
 * - Automatic cleanup (unsubscribe + close writer) when the client
 *   disconnects (AbortSignal).
 */
export function observableToSseResponse(
  events$: Observable<BaseEvent>,
  signal: AbortSignal,
): Response {
  const stream = new TransformStream();
  const writer = stream.writable.getWriter();
  // Response bodies are bytes; Node rejects strings when one is read.
  const encode = (event: BaseEvent) =>
    TEXT_ENCODER.encode(`data: ${JSON.stringify(event)}\n\n`);
  let streamClosed = false;
  let subscription: Subscription | null = null;
  let heartbeatTimer: ReturnType<typeof setInterval> | null = null;

  const cleanup = async () => {
    if (streamClosed) return;
    streamClosed = true;
    signal.removeEventListener("abort", onAbort);
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    subscription?.unsubscribe();
    try {
      await writer.close();
    } catch {
      // Stream already closed
    }
  };

  // Clean up when the client disconnects
  const onAbort = () => void cleanup();
  signal.addEventListener("abort", onAbort, { once: true });
  // Readable.fromWeb cancels this body when the HTTP response disconnects.
  // That rejects writer.closed even if the fully-read POST request never
  // emits 'aborted'. Release the subscription and heartbeat in that path too.
  void writer.closed.catch(() => cleanup());

  const sendHeartbeat = () => {
    if (signal.aborted || streamClosed) {
      void cleanup();
      return;
    }
    writer.write(HEARTBEAT_PAYLOAD).catch(() => void cleanup());
  };
  // The first one tells the app that it can count on them: without any for a
  // while, it takes the connection for dead.
  sendHeartbeat();
  heartbeatTimer = setInterval(sendHeartbeat, HEARTBEAT_INTERVAL_MS);

  subscription = events$.subscribe({
    next: async (event) => {
      if (signal.aborted || streamClosed) return;
      try {
        await writer.write(encode(event));
      } catch (error) {
        if (error instanceof Error && error.name === "AbortError") {
          void cleanup();
        }
      }
    },
    error: async (error) => {
      console.error("[ajora] A run stream failed:", error);
      const failure = {
        type: EventType.RUN_ERROR,
        code: "internal_error",
        message: "Something went wrong on the server.",
      } as BaseEvent;
      // Without it, a cut-off answer would look like a lost connection.
      if (!streamClosed) {
        await writer.write(encode(failure)).catch(() => {});
      }
      await cleanup();
    },
    complete: async () => {
      await cleanup();
    },
  });

  // If the signal was already aborted before we subscribed, clean up now
  if (signal.aborted) {
    void cleanup();
  }

  return new Response(stream.readable, {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream",
      // A compressing proxy, or the decoder in the app, can hold back the end
      // of an event until the next one comes.
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
    },
  });
}
