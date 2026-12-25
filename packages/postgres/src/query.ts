import { UNTITLED } from "@ajora/server";
import {
  compactEvents,
  type BaseEvent,
  type Interrupt,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import type { PoolClient } from "pg";
import {
  type ContextRun,
  forbidden,
  interruptsOf,
  joinDelta,
  type PersistedContext,
} from "@ajora/server/runner";
import { inTransaction, SCHEMA_VERSION, toJson, type Db } from "./db";

export interface GeneratedTitle {
  title: string;
  /** Stored with the thread and sent to the app with the title. */
  metadata?: Record<string, unknown>;
}

/**
 * Creates the thread, or marks it as used, in one statement: two users who
 * send the same new id at once cannot both get it, and an owner never changes.
 */
export const ensureThread = async (
  db: Db,
  threadId: string,
  userId: string,
): Promise<void> => {
  const { tables } = db;
  const result = await db.pool.query(
    `INSERT INTO ${tables.threads} (id, title, user_id, metadata)
       VALUES ($1, $2, $3, '{}'::jsonb)
     ON CONFLICT (id) DO UPDATE SET updated_at = NOW()
       WHERE ${tables.threads}.user_id = EXCLUDED.user_id`,
    [threadId, UNTITLED, userId],
  );
  if (result.rowCount !== 1) throw forbidden();
};

/** Passes for a thread that does not exist yet: there is nothing to see. */
export const assertThreadOwner = async (
  db: Db,
  threadId: string,
  userId: string,
): Promise<void> => {
  // As text, because the column is an integer in some existing databases.
  const { rows } = await db.pool.query<{ user_id: string | null }>(
    `SELECT user_id::text AS user_id FROM ${db.tables.threads} WHERE id = $1`,
    [threadId],
  );
  if (rows.length > 0 && rows[0].user_id !== userId) throw forbidden();
};

export interface RunToStore {
  threadId: string;
  runId: string;
  userId: string;
  parentRunId: string | null;
  events: BaseEvent[];
  input: RunAgentInput;
}

/** Holds the thread's saves and copies back, one at a time. False when gone. */
export const lockThread = async (
  { tables }: Db,
  client: PoolClient,
  threadId: string,
): Promise<boolean> => {
  const { rows } = await client.query(
    `SELECT 1 FROM ${tables.threads} WHERE id = $1 FOR NO KEY UPDATE`,
    [threadId],
  );
  return rows.length === 1;
};

/** `compactEvents`, which forgets which subagent a joined delta is from. */
function compact(events: BaseEvent[]): BaseEvent[] {
  type Origin = {
    messageId?: string;
    toolCallId?: string;
    subagentRunId?: string;
  };
  const idOf = ({ messageId, toolCallId }: Origin) => messageId ?? toolCallId;
  const origins = new Map<string | undefined, string>();
  for (const event of events as Origin[]) {
    if (event.subagentRunId) origins.set(idOf(event), event.subagentRunId);
  }
  const compacted = compactEvents(events);
  if (origins.size === 0) return compacted;
  return compacted.map((event) => {
    const id = idOf(event as Origin);
    const subagentRunId = id && origins.get(id);
    return subagentRunId ? { ...event, subagentRunId } : event;
  });
}

/** `compactEvents` leaves the events it does not know, such as reasoning. */
const joinDeltas = (events: BaseEvent[]): BaseEvent[] =>
  events.reduce<BaseEvent[]>((joined, event) => {
    const merged = joinDelta(joined.at(-1), event);
    if (merged) joined[joined.length - 1] = merged;
    else joined.push(event);
    return joined;
  }, []);

export const insertRun = (
  { tables }: Db,
  client: PoolClient,
  run: RunToStore,
  onConflict = "",
) =>
  client.query(
    // The clock, not the start of the transaction: with the thread locked,
    // runs get their ids and times in the same order.
    `INSERT INTO ${tables.runs}
       (thread_id, user_id, run_id, parent_run_id, events, input, version,
        created_at)
       VALUES ($1, $2, $3, $4, $5, $6, $7, clock_timestamp()) ${onConflict}`,
    [
      run.threadId,
      run.userId,
      run.runId,
      run.parentRunId,
      toJson(joinDeltas(compact(run.events))),
      toJson(run.input),
      SCHEMA_VERSION,
    ],
  );

/** False when the thread was deleted in the meantime. */
export const storeRun = (
  db: Db,
  run: RunToStore,
  /** Commits with the run or not at all. */
  withinSave?: (client: PoolClient) => Promise<void>,
): Promise<boolean> =>
  inTransaction(db, async (client) => {
    if (!(await lockThread(db, client, run.threadId))) return false;
    await insertRun(db, client, run);
    await withinSave?.(client);
    return true;
  });

/**
 * Whether this run is the last one and directly follows its parent. Not so when
 * a stopped run was saved while the next one was already being answered: then
 * neither knew what the other said.
 */
export const isNextRun = async (
  { pool, tables }: Db,
  threadId: string,
  runId: string,
  parentRunId: string | null,
): Promise<boolean> => {
  const { rows } = await pool.query<{ run_id: string }>(
    `SELECT run_id FROM ${tables.runs} WHERE thread_id = $1
       ORDER BY created_at DESC, id DESC LIMIT 2`,
    [threadId],
  );
  return rows[0]?.run_id === runId && (rows[1]?.run_id ?? null) === parentRunId;
};

export const getLatestRunId = async (
  db: Db,
  threadId: string,
): Promise<string | null> => {
  const { rows } = await db.pool.query<{ run_id: string }>(
    `SELECT run_id FROM ${db.tables.runs}
       WHERE thread_id = $1
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    [threadId],
  );
  return rows[0]?.run_id ?? null;
};

/** What the thread's last run asked the user. */
export const getOpenInterrupts = async (
  db: Db,
  threadId: string,
  userId: string,
): Promise<Interrupt[]> => {
  const { rows } = await db.pool.query<{ last: BaseEvent | null }>(
    `SELECT events->-1 AS last FROM ${db.tables.runs}
       WHERE thread_id = $1 AND user_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT 1`,
    [threadId, userId],
  );
  return interruptsOf(rows[0]?.last ?? undefined);
};

/** The thread's latest runs, or all of them, oldest first. */
export const getThreadRuns = async (
  db: Db,
  threadId: string,
  userId: string,
  limit?: number,
): Promise<ContextRun[]> => {
  const { rows } = await db.pool.query<ContextRun>(
    `SELECT events, input
       FROM ${db.tables.runs}
       WHERE thread_id = $1 AND user_id = $2
       ORDER BY created_at DESC, id DESC
       LIMIT $3`,
    // LIMIT NULL means no limit.
    [threadId, userId, limit ?? null],
  );
  return rows.reverse();
};

export interface StoredContext {
  through_run_id: string;
  context_version: number;
  token_budget: number;
  messages: Message[];
}

export const getThreadContext = async (
  db: Db,
  threadId: string,
  userId: string,
): Promise<StoredContext | null> => {
  const { rows } = await db.pool.query<StoredContext>(
    `SELECT through_run_id, context_version, token_budget, messages
       FROM ${db.tables.threadContexts}
       WHERE thread_id = $1 AND user_id = $2`,
    [threadId, userId],
  );
  return rows[0] ?? null;
};

export const upsertThreadContext = async (
  db: Db,
  threadId: string,
  userId: string,
  throughRunId: string,
  context: PersistedContext,
  stats: object,
): Promise<void> => {
  await db.pool.query(
    `INSERT INTO ${db.tables.threadContexts}
       (thread_id, user_id, through_run_id, context_version,
        token_budget, token_count, messages, stats, updated_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, NOW())
     ON CONFLICT (thread_id) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       through_run_id = EXCLUDED.through_run_id,
       context_version = EXCLUDED.context_version,
       token_budget = EXCLUDED.token_budget,
       token_count = EXCLUDED.token_count,
       messages = EXCLUDED.messages,
       stats = EXCLUDED.stats,
       updated_at = NOW()`,
    [
      threadId,
      userId,
      throughRunId,
      context.version,
      context.tokenBudget,
      context.tokenCount,
      toJson(context.messages),
      toJson(stats),
    ],
  );
};

/** How long a claim lasts without being renewed. */
const RUN_LEASE_SECONDS = 60;

// Both sides use the database clock. A claim without a lease was made by
// something that does not renew it, so it does not hold the thread.
const leaseExpired = (db: Db) =>
  `COALESCE(${db.tables.runState}.lease_expires_at <= NOW(), true)`;

const NEW_LEASE = `NOW() + INTERVAL '${RUN_LEASE_SECONDS} seconds'`;

// Atomically claim a thread for a new run. One INSERT ... ON CONFLICT, so
// two concurrent /run requests on the same thread cannot both pass the "is
// it already running?" check. Returns true if this caller won the claim,
// false if another live run holds it.
export const tryClaimRun = async (
  db: Db,
  threadId: string,
  runId: string,
): Promise<boolean> => {
  const result = await db.pool.query(
    `INSERT INTO ${db.tables.runState}
       (thread_id, is_running, current_run_id, updated_at, lease_expires_at)
       VALUES ($1, true, $2, NOW(), ${NEW_LEASE})
     ON CONFLICT (thread_id) DO UPDATE SET
       is_running = true,
       current_run_id = EXCLUDED.current_run_id,
       updated_at = NOW(),
       lease_expires_at = EXCLUDED.lease_expires_at
     WHERE ${db.tables.runState}.is_running = false OR ${leaseExpired(db)}`,
    [threadId, runId],
  );
  return (result.rowCount ?? 0) === 1;
};

/** Extends a claim. False when this run no longer holds the thread. */
export const renewRunLease = async (
  db: Db,
  threadId: string,
  runId: string,
): Promise<boolean> => {
  const result = await db.pool.query(
    `UPDATE ${db.tables.runState}
       SET lease_expires_at = ${NEW_LEASE}, updated_at = NOW()
       WHERE thread_id = $1
         AND is_running = true
         AND current_run_id = $2`,
    [threadId, runId],
  );
  return (result.rowCount ?? 0) === 1;
};

// Atomically release a claim. Only flips is_running from true → false, so a
// stop() racing with a natural finish can detect that the run already ended
// (rowCount === 0), and only for the run that holds it, so a run that ends
// late cannot unlock the one that took its place.
export const tryReleaseRun = async (
  db: Db,
  threadId: string,
  runId: string,
): Promise<boolean> => {
  const result = await db.pool.query(
    `UPDATE ${db.tables.runState}
       SET is_running = false, lease_expires_at = NULL, updated_at = NOW()
       WHERE thread_id = $1
         AND is_running = true
         AND current_run_id = $2`,
    [threadId, runId],
  );
  return (result.rowCount ?? 0) === 1;
};

/**
 * Gives up claims without calling their runs finished: `recoverRun` then saves
 * what they had said.
 */
export const abandonRuns = async (db: Db, runIds: string[]): Promise<void> => {
  await db.pool.query(
    `UPDATE ${db.tables.runState}
       SET lease_expires_at = NOW(), updated_at = NOW()
       WHERE current_run_id = ANY($1::text[]) AND is_running = true`,
    [runIds],
  );
};

/**
 * Frees the thread and leaves word for the process that is answering. Returns
 * the run that was stopped, or null when nothing was running.
 */
export const requestStop = async (
  db: Db,
  threadId: string,
): Promise<string | null> => {
  const { rows } = await db.pool.query<{ stopped_run_id: string }>(
    `UPDATE ${db.tables.runState}
       SET is_running = false, lease_expires_at = NULL, updated_at = NOW(),
           stopped_run_id = current_run_id
       WHERE thread_id = $1 AND is_running = true AND NOT ${leaseExpired(db)}
       RETURNING stopped_run_id`,
    [threadId],
  );
  return rows[0]?.stopped_run_id ?? null;
};

export interface RunState {
  isRunning: boolean;
  /** Its process died, or gave up, before the run was over. */
  isAbandoned: boolean;
  currentRunId: string | null;
}

export const getRunState = async (
  db: Db,
  threadId: string,
): Promise<RunState> => {
  const { rows } = await db.pool.query<{
    is_running: boolean;
    is_abandoned: boolean;
    current_run_id: string | null;
  }>(
    `SELECT (is_running AND NOT ${leaseExpired(db)}) AS is_running,
            (is_running AND ${leaseExpired(db)}) AS is_abandoned,
            current_run_id
       FROM ${db.tables.runState}
       WHERE thread_id = $1`,
    [threadId],
  );
  const row = rows[0];
  return {
    isRunning: row?.is_running ?? false,
    isAbandoned: row?.is_abandoned ?? false,
    currentRunId: row?.current_run_id ?? null,
  };
};

export const getThreadTitle = async (
  db: Db,
  threadId: string,
): Promise<string> => {
  const { rows } = await db.pool.query<{ title: string }>(
    `SELECT title FROM ${db.tables.threads} WHERE id = $1`,
    [threadId],
  );
  return rows[0]?.title ?? UNTITLED;
};

/** False when the thread got a title in the meantime, e.g. from the user. */
export const saveGeneratedTitle = async (
  db: Db,
  threadId: string,
  { title, metadata = {} }: GeneratedTitle,
): Promise<boolean> => {
  const result = await db.pool.query(
    `UPDATE ${db.tables.threads}
       SET title = $1,
           metadata = COALESCE(metadata, '{}'::jsonb) || $2::jsonb,
           updated_at = NOW()
       WHERE id = $3 AND title = $4`,
    [title, toJson(metadata), threadId, UNTITLED],
  );
  return result.rowCount === 1;
};
