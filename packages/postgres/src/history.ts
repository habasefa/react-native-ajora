import type { Message } from "@ag-ui/client";
import {
  answeredQuestion,
  collectMessages,
  forbidden,
} from "@ajora/server/runner";
import type { PoolClient } from "pg";
import { inTransaction, toJson, type Db } from "./db";
import { lockThread } from "./query";

/** How many runs are copied at a time. Old ones can hold a whole chat each. */
const RUNS_PER_COPY = 20;

/**
 * Brings the thread's messages up to date with its runs. The runs are the
 * record; copying them when they are read keeps saving an answer cheap and
 * takes in threads from before this table existed.
 */
export async function syncMessages(
  db: Db,
  threadId: string,
  userId: string,
): Promise<void> {
  const { rows } = await db.pool.query<{
    user_id: string | null;
    is_behind: boolean;
  }>(
    `SELECT user_id::text AS user_id, EXISTS (
              SELECT 1 FROM ${db.tables.runs}
                WHERE thread_id = t.id AND id > t.indexed_run) AS is_behind
       FROM ${db.tables.threads} t WHERE id = $1`,
    [threadId],
  );
  if (!rows[0]) return;
  if (rows[0].user_id !== userId) throw forbidden();
  if (!rows[0].is_behind) return;
  while (await copyRuns(db, threadId, userId));
}

/** False when nothing is left to copy. */
function copyRuns(db: Db, threadId: string, userId: string): Promise<boolean> {
  const { tables } = db;
  return inTransaction(db, async (client) => {
    if (!(await lockThread(db, client, threadId))) return false;
    const { rows: runs } = await client.query<
      Parameters<typeof collectMessages>[0][number] & {
        id: number;
        is_own: boolean;
      }
    >(
      `SELECT id, events, input, COALESCE(user_id = $2, false) AS is_own
         FROM ${tables.runs}
         WHERE thread_id = $1 AND id >
           (SELECT indexed_run FROM ${tables.threads} WHERE id = $1)
         ORDER BY id
         LIMIT ${RUNS_PER_COPY}`,
      [threadId, userId],
    );
    if (runs.length === 0) return false;
    for (const run of runs) {
      if (run.is_own) await copyRun(db, client, threadId, run);
    }
    await client.query(
      `UPDATE ${tables.threads} SET indexed_run = $2 WHERE id = $1`,
      [threadId, runs.at(-1)!.id],
    );
    return runs.length === RUNS_PER_COPY;
  });
}

async function copyRun(
  { tables }: Db,
  client: PoolClient,
  threadId: string,
  run: Parameters<typeof collectMessages>[0][number],
): Promise<void> {
  const question = answeredQuestion(run);
  if (question) {
    // Only a question that was answered again has anything after it.
    await client.query(
      `DELETE FROM ${tables.messages}
         WHERE thread_id = $1 AND position >
           (SELECT position FROM ${tables.messages}
              WHERE thread_id = $1 AND message_id = $2)`,
      [threadId, question],
    );
  }
  // A message keeps its first place. Only what the server generated may
  // replace what is there.
  await client.query(
    `INSERT INTO ${tables.messages} AS m
         (thread_id, position, message_id, generated, message)
       SELECT $1, last.position + item.n, item.value->'message'->>'id',
              (item.value->>'generated')::boolean, item.value->'message'
         FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY AS item(value, n),
              (SELECT COALESCE(MAX(position), 0) AS position
                 FROM ${tables.messages} WHERE thread_id = $1) AS last
       ON CONFLICT (thread_id, message_id) DO UPDATE
         SET message = EXCLUDED.message, generated = true
         WHERE EXCLUDED.generated
           AND EXCLUDED.message->>'role' IN ('assistant', 'tool')`,
    [threadId, toJson(collectMessages([run]))],
  );
}

/**
 * Up to `limit` messages before one of them, or the last ones, oldest first.
 * None when that message does not exist.
 */
export async function readMessages(
  { pool, tables }: Db,
  threadId: string,
  { before, limit }: { before?: string; limit?: number } = {},
): Promise<Message[]> {
  const { rows } = await pool.query<{ message: Message }>(
    `SELECT message FROM ${tables.messages}
       WHERE thread_id = $1 AND position < CASE
         WHEN $2::text IS NULL THEN 2147483647
         ELSE (SELECT position FROM ${tables.messages}
                 WHERE thread_id = $1 AND message_id = $2) END
       ORDER BY position DESC
       LIMIT $3`,
    [threadId, before ?? null, limit ?? null],
  );
  return rows.map(({ message }) => message).reverse();
}
