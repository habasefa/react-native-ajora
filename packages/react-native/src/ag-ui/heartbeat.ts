import { AjoraError } from "../shared";

/** `@ajora/server` sends one every 15 s. */
const MAX_SILENCE_MS = 40_000;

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
 */
export function withHeartbeatCheck(response: Response): Response {
  const { ok, status, statusText, headers, body } = response;
  const getReader = () => {
    const reader = body!.getReader();
    let hasHeartbeat = false;

    const read = async () => {
      if (!hasHeartbeat) return reader.read();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const silence = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          reject(
            new AjoraError(
              `The server sent nothing, not even a heartbeat, for ${MAX_SILENCE_MS} ms`,
              { kind: "network" },
            ),
          );
        }, MAX_SILENCE_MS);
      });
      try {
        return await Promise.race([reader.read(), silence]);
      } finally {
        clearTimeout(timer);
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
