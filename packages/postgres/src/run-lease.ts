import type { Db } from "./db";
import { withDeadline } from "./deadline";
import { renewRunLease, tryReleaseRun } from "./query";

/** Four chances to renew within one lease (see RUN_LEASE_SECONDS). */
const RENEW_INTERVAL_MS = 15_000;
const QUERY_TIMEOUT_MS = 5_000;

/**
 * Keeps a claimed thread claimed while its run lives. If this process dies
 * the renewals stop and the thread frees itself. Whether the run still holds
 * the thread is for `RunJournal` to notice.
 */
export class RunLease {
  private timer?: ReturnType<typeof setInterval>;
  private renewing = false;
  /** From when this run started to let go of the thread. */
  isReleased = false;

  constructor(
    private readonly db: Db,
    private readonly threadId: string,
    private readonly runId: string,
  ) {}

  keepAlive(): void {
    this.timer = setInterval(() => void this.renew(), RENEW_INTERVAL_MS);
    this.timer.unref();
  }

  /** Renews no more; the claim runs out unless it is released. */
  letGo(): void {
    this.isReleased = true;
    clearInterval(this.timer);
  }

  /**
   * The end-of-run release: never throws or hangs. If the database cannot be
   * reached, the lease simply runs out.
   */
  async releaseAtEnd(): Promise<void> {
    this.letGo();
    try {
      await withDeadline(
        tryReleaseRun(this.db, this.threadId, this.runId),
        QUERY_TIMEOUT_MS,
      );
    } catch (error) {
      console.error("[ajora] Could not release the run lease:", error);
    }
  }

  private async renew(): Promise<void> {
    if (this.renewing) return;
    this.renewing = true;
    try {
      await withDeadline(
        renewRunLease(this.db, this.threadId, this.runId),
        QUERY_TIMEOUT_MS,
      );
    } catch (error) {
      // The lease outlives several failed renewals; the next one may succeed.
      console.error("[ajora] Could not renew the run lease:", error);
    } finally {
      this.renewing = false;
    }
  }
}
