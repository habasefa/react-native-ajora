const BASE_DELAY_MS = 500;
export const MAX_DELAY_MS = 5_000;

/**
 * The pause before another attempt. Grows up to a limit, with jitter so that
 * clients do not come back all at once.
 */
export function backoff(attempt: number): number {
  const delay = Math.min(BASE_DELAY_MS * 2 ** attempt, MAX_DELAY_MS);
  return delay * (1 - Math.random() * 0.25);
}
