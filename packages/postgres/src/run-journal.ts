import type { BaseEvent } from "@ag-ui/client";
import { joinDelta } from "@ajora/server/runner";
import type { ActiveRun } from "./active-run";
import { toJson, type Db } from "./db";
import { orTimeout } from "./deadline";
import { appendEvents, sweepEvents, type EventBatch } from "./event-log";

const INTERVAL_MS = 500;
const QUERY_TIMEOUT_MS = 5_000;
/** How long the end of a run is kept for a database that does not answer. */
const GIVE_UP_MS = 60_000;
const SWEEP_INTERVAL_MS = 60_000;

interface Entry {
  seq: number;
  /** Not written yet, neighbouring deltas joined. */
  events: BaseEvent[];
  /** Being written. Stays the same until it is, so a repeat does no harm. */
  batch?: EventBatch;
  endedAt?: number;
}

/**
 * Connects the runs of this process with the others through the database:
 * writes down what they say, for whoever rejoins elsewhere, and notices when
 * another process stopped them or took their thread. All runs share one insert
 * and one read per interval, however many there are.
 */
export class RunJournal {
  private readonly entries = new Map<ActiveRun, Entry>();
  private timer?: ReturnType<typeof setInterval>;
  private working?: Promise<void>;
  private isFailing = false;
  private sweptAt = 0;

  constructor(private readonly db: Db) {}

  follow(run: ActiveRun): void {
    const entry: Entry = { seq: 0, events: [] };
    this.entries.set(run, entry);
    run.events$().subscribe({
      next: (event) => {
        const joined = joinDelta(entry.events.at(-1), event);
        if (joined) entry.events[entry.events.length - 1] = joined;
        else entry.events.push(event);
      },
      complete: () => {
        entry.endedAt = Date.now();
        void this.flush();
      },
    });
    if (this.timer) return;
    this.timer = setInterval(() => {
      // A slow database gets one request at a time.
      if (!this.working) void this.flush();
    }, INTERVAL_MS);
    this.timer.unref();
  }

  /** Writes all that was said so far. Never rejects. */
  flush(): Promise<void> {
    const work = (this.working ?? Promise.resolve()).then(() => this.work());
    this.working = work;
    void work.then(() => {
      if (this.working === work) this.working = undefined;
    });
    return work;
  }

  private async work(): Promise<void> {
    try {
      await orTimeout(this.write(), QUERY_TIMEOUT_MS);
      await orTimeout(this.checkClaims(), QUERY_TIMEOUT_MS);
      this.isFailing = false;
    } catch (error) {
      if (!this.isFailing) {
        console.error("[ajora] Could not reach the event log:", error);
      }
      this.isFailing = true;
    }
    this.dropEnded();
  }

  private async write(): Promise<void> {
    const batches: EventBatch[] = [];
    for (const [{ runId, threadId }, entry] of this.entries) {
      if (!entry.batch && entry.events.length > 0) {
        const events = toJson(entry.events);
        entry.seq += 1;
        entry.batch = { runId, threadId, seq: entry.seq, events };
        entry.events = [];
      }
      if (entry.batch) batches.push(entry.batch);
    }
    if (batches.length === 0) return;
    await appendEvents(this.db, batches);
    for (const entry of this.entries.values()) {
      if (entry.batch && batches.includes(entry.batch)) entry.batch = undefined;
    }
  }

  private async checkClaims(): Promise<void> {
    const holding = [...this.entries.keys()].filter(isHolding);
    if (holding.length === 0) return;
    const { rows } = await this.db.pool.query<{
      thread_id: string;
      holder: string | null;
      stopped_run_id: string | null;
    }>(
      `SELECT thread_id, stopped_run_id,
              CASE WHEN is_running THEN current_run_id END AS holder
         FROM ${this.db.tables.runState} WHERE thread_id = ANY($1::text[])`,
      [holding.map(({ threadId }) => threadId)],
    );
    const states = new Map(rows.map((row) => [row.thread_id, row]));
    for (const run of holding) {
      const state = states.get(run.threadId);
      // It may have ended while the answer was on its way.
      if (state?.holder === run.runId || !isHolding(run)) continue;
      if (!state || state.stopped_run_id === run.runId) {
        // Stopped, or its thread was deleted.
        run.stopRequested = true;
        run.abort();
      } else {
        console.warn(`[ajora] Run ${run.runId} lost its thread; aborting it`);
        run.interrupt("lease_lost");
      }
    }
  }

  private dropEnded(): void {
    for (const [run, { endedAt, batch, events }] of this.entries) {
      if (endedAt === undefined) continue;
      const isWritten = !batch && events.length === 0;
      if (isWritten || Date.now() - endedAt > GIVE_UP_MS) {
        this.entries.delete(run);
      }
    }
    if (this.entries.size > 0) return;
    clearInterval(this.timer);
    this.timer = undefined;
    if (this.isFailing || Date.now() - this.sweptAt < SWEEP_INTERVAL_MS) return;
    this.sweptAt = Date.now();
    sweepEvents(this.db).catch((error) => {
      console.error("[ajora] Could not clear the event log:", error);
    });
  }
}

const isHolding = (run: ActiveRun) =>
  run.lease !== undefined &&
  !run.lease.isReleased &&
  !run.stopRequested &&
  !run.interruption;
