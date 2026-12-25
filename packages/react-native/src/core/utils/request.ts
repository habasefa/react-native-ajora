import { AjoraError, readResponseError } from "../../shared";

const BASE_DELAY_MS = 500;
/** A longer wait is the user's decision, not something to do silently. */
const MAX_DELAY_MS = 5_000;

export interface RequestJsonOptions {
  /**
   * How often to try again after a temporary failure. Only for requests that
   * change nothing on the server: a lost answer does not mean that the server
   * did not act on the request.
   */
  maxRetries?: number;
}

/**
 * Send a request and parse its JSON answer. Every failure, from a lost
 * connection to an answer that is not JSON, rejects with an `AjoraError`.
 */
export async function requestJson<T>(
  url: string,
  init: RequestInit,
  { maxRetries = 0 }: RequestJsonOptions = {},
): Promise<T> {
  for (let attempt = 0; ; attempt++) {
    try {
      return await requestJsonOnce<T>(url, init);
    } catch (error) {
      const failure = init.signal?.aborted
        ? AjoraError.from(error, { kind: "aborted" })
        : AjoraError.from(error);
      const delay = failure.retryAfterMs ?? backoff(attempt);
      if (
        !failure.isRetryable ||
        attempt >= maxRetries ||
        delay > MAX_DELAY_MS
      ) {
        throw failure;
      }
      await wait(delay, init.signal);
    }
  }
}

async function requestJsonOnce<T>(url: string, init: RequestInit): Promise<T> {
  if (typeof fetch === "undefined") {
    throw new AjoraError("fetch is not available", { kind: "configuration" });
  }

  let response: Response;
  try {
    response = await fetch(url, init);
  } catch (error) {
    throw AjoraError.from(error, { fallback: "network" });
  }

  if (!response.ok) {
    throw await readResponseError(response);
  }
  try {
    return (await response.json()) as T;
  } catch (error) {
    throw AjoraError.from(error, { fallback: "protocol" });
  }
}

/** Exponential, with jitter so that clients do not come back all at once. */
function backoff(attempt: number): number {
  return BASE_DELAY_MS * 2 ** attempt * (1 - Math.random() * 0.25);
}

function wait(ms: number, signal?: AbortSignal | null): Promise<void> {
  return new Promise((resolve, reject) => {
    const onAbort = () => {
      clearTimeout(timer);
      reject(new AjoraError("The request was aborted", { kind: "aborted" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted) onAbort();
    else signal?.addEventListener("abort", onAbort, { once: true });
  });
}
