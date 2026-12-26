import type { Observable } from "rxjs";
import { AjoraError } from "../shared";

/** `@ajora/server` sends one every 15 s. */
const MAX_SILENCE_MS = 40_000;
/** When there is a reason to doubt the connection. */
const MAX_DOUBTFUL_SILENCE_MS = 2_000;

const COLON = 58;
const LINE_FEED = 10;

/** Whether a line starts with a colon: a comment, which nothing else shows. */
const hasComment = (bytes: Uint8Array) =>
  bytes.some(
    (byte, index) =>
      byte === COLON && (index === 0 || bytes[index - 1] === LINE_FEED),
  );

/**
 * Makes reading `response` fail when its connection is dead. A phone that
 * changes networks or was asleep often gets no error for that: it just never
 * receives anything again.
 *
 * Only for servers that send heartbeats, which is known from the first one on.
 * For others, silence can also mean that the agent is working.
 *
 * `checkNow` emits when the connection may have died, e.g. because the app was
 * in the background. If nothing arrives soon after that, it counts as dead: to
 * join a run again is cheaper than to wait for the next heartbeat.
 */
export function withHeartbeatCheck(
  response: Response,
  checkNow?: Observable<void>,
): Response {
  const { ok, status, statusText, headers, body } = response;
  const getReader = () => {
    const reader = body!.getReader();
    let hasHeartbeat = false;

    const read = async () => {
      if (!hasHeartbeat) return reader.read();
      const timers: ReturnType<typeof setTimeout>[] = [];
      let checks: { unsubscribe: () => void } | undefined;
      const silence = new Promise<never>((_, reject) => {
        const failAfter = (ms: number) => {
          const error = new AjoraError(
            `The server sent nothing, not even a heartbeat, for ${ms} ms`,
            { kind: "network" },
          );
          timers.push(setTimeout(() => reject(error), ms));
        };
        failAfter(MAX_SILENCE_MS);
        checks = checkNow?.subscribe(() => failAfter(MAX_DOUBTFUL_SILENCE_MS));
      });
      try {
        return await Promise.race([reader.read(), silence]);
      } finally {
        timers.forEach(clearTimeout);
        checks?.unsubscribe();
      }
    };

    return {
      read: async () => {
        const chunk = await read();
        hasHeartbeat ||= !!chunk.value && hasComment(chunk.value);
        return chunk;
      },
      cancel: (reason?: unknown) => reader.cancel(reason),
      releaseLock: () => reader.releaseLock(),
    };
  };
  // AG-UI reads nothing else, and a `Response` cannot be built around a body
  // in React Native.
  return { ok, status, statusText, headers, body: { getReader } } as never;
}
