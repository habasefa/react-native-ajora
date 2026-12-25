import { EventType, type BaseEvent, type RunStartedEvent } from "@ag-ui/client";
import { finalizeRunEvents, incompleteRunError } from "@ajora/server/runner";
import { inTransaction, type Db } from "./db";
import {
  getLatestRunId,
  getRunState,
  insertRun,
  lockThread,
  type RunState,
} from "./query";

export interface EventBatch {
  runId: string;
  /** Counts up from 1 within a run. */
  seq: number;
  threadId: string;
  /** JSON array of events. */
  events: string;
}

/** Safe to repeat with the same batches when the reply was lost. */
export async function appendEvents(
  { pool, tables }: Db,
  batches: EventBatch[],
): Promise<void> {
  await pool.query(
    `INSERT INTO ${tables.runEvents} (run_id, seq, thread_id, events)
       SELECT run_id, seq, thread_id, events::jsonb
         FROM unnest($1::text[], $2::int[], $3::text[], $4::text[])
           AS batch(run_id, seq, thread_id, events)
       ON CONFLICT (run_id, seq) DO NOTHING`,
    [
      batches.map(({ runId }) => runId),
      batches.map(({ seq }) => seq),
      batches.map(({ threadId }) => threadId),
      batches.map(({ events }) => events),
    ],
  );
}

export interface LoggedEvents {
  events: BaseEvent[];
  /** Pass as `after` to read on. */
  seq: number;
}

export async function readEvents(
  { pool, tables }: Db,
  runId: string,
  after = 0,
): Promise<LoggedEvents> {
  const { rows } = await pool.query<LoggedEvents>(
    `SELECT seq, events FROM ${tables.runEvents}
       WHERE run_id = $1 AND seq > $2 ORDER BY seq`,
    [runId, after],
  );
  return {
    events: rows.flatMap((row) => row.events),
    seq: rows.at(-1)?.seq ?? after,
  };
}

/**
 * Drops the log of runs that were over some time ago. One whose process died
 * stays until `recoverRun` has saved it.
 */
export async function sweepEvents({ pool, tables }: Db): Promise<void> {
  await pool.query(
    `DELETE FROM ${tables.runEvents} e
       WHERE created_at < NOW() - INTERVAL '10 minutes'
         AND NOT EXISTS (
           SELECT 1 FROM ${tables.runState}
             WHERE thread_id = e.thread_id
               AND is_running AND current_run_id = e.run_id)`,
  );
}

/**
 * Saves what a run had said when its process died, so that neither the
 * question nor the half answer is lost, and frees its thread.
 */
export async function recoverRun(
  db: Db,
  threadId: string,
  userId: string,
): Promise<RunState> {
  const state = await getRunState(db, threadId);
  const { isAbandoned, currentRunId: runId } = state;
  if (!isAbandoned || !runId) return state;

  const { events } = await readEvents(db, runId);
  const started = events.find(({ type }) => type === EventType.RUN_STARTED);
  const input = (started as RunStartedEvent | undefined)?.input;
  const parentRunId = await getLatestRunId(db, threadId);
  await inTransaction(db, async (client) => {
    if (!(await lockThread(db, client, threadId))) return;
    const { rowCount } = await client.query(
      `UPDATE ${db.tables.runState}
         SET is_running = false, lease_expires_at = NULL, updated_at = NOW()
         WHERE thread_id = $1 AND current_run_id = $2 AND is_running
           AND COALESCE(lease_expires_at <= NOW(), true)`,
      [threadId, runId],
    );
    // Someone else recovered it, or it holds the thread again.
    if (!rowCount || !input) return;
    finalizeRunEvents(events, {
      interruptionMessage: incompleteRunError().message,
    });
    await insertRun(
      db,
      client,
      { threadId, runId, userId, parentRunId, events, input },
      // It may have died just after saving.
      "ON CONFLICT (run_id) DO NOTHING",
    );
  });
  return { ...state, isAbandoned: false };
}
