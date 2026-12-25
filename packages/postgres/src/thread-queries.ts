import {
  UNTITLED,
  type CreateThreadRequest,
  type ListThreadsRequest,
  type Thread,
  type ThreadPage,
  type UpdateThreadRequest,
} from "@ajora/server";
import { forbidden, invalid, threadNotFound } from "@ajora/server/runner";
import { inTransaction, toJson, type Db } from "./db";

interface ThreadRow {
  id: string;
  title: string;
  metadata: Record<string, unknown> | null;
  created_at: Date;
  updated_at: Date;
}

const COLUMNS = "id, title, metadata, created_at, updated_at";

const toThread = (row: ThreadRow): Thread => ({
  id: row.id,
  title: row.title,
  metadata: row.metadata ?? {},
  createdAt: new Date(row.created_at),
  updatedAt: new Date(row.updated_at),
});

export async function listThreads(
  { pool, tables }: Db,
  { user, cursor }: ListThreadsRequest,
  limit: number,
): Promise<ThreadPage> {
  // Microseconds, as Postgres keeps them. A JavaScript date would round them
  // and the next page would skip threads.
  const [, time = null, id = null] = /^(\d{1,17})\|(.+)$/s.exec(
    Buffer.from(cursor ?? "", "base64url").toString(),
  ) ?? [null];
  if (cursor && !id) throw invalid(`'cursor' is not valid`);

  // Someone wrote in a thread that was ever claimed by a run. Threads that
  // were only opened all look the same and would fill the list.
  const { rows } = await pool.query<ThreadRow & { used: string }>(
    `SELECT ${COLUMNS},
            (EXTRACT(EPOCH FROM updated_at) * 1000000)::bigint::text AS used
       FROM ${tables.threads} t
       WHERE user_id = $1
         AND ($2::bigint IS NULL OR (updated_at, id) <
              (TIMESTAMPTZ 'epoch' + $2::bigint * INTERVAL '1 microsecond',
               $3::text))
         AND (title <> $4
           OR EXISTS (SELECT 1 FROM ${tables.runState} WHERE thread_id = t.id)
           OR EXISTS (SELECT 1 FROM ${tables.runs} WHERE thread_id = t.id))
       ORDER BY updated_at DESC, id DESC
       LIMIT $5`,
    [user.id, time, id, UNTITLED, limit + 1],
  );
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    threads: page.map(toThread),
    nextCursor:
      last && rows.length > limit
        ? Buffer.from(`${last.used}|${last.id}`).toString("base64url")
        : null,
  };
}

export async function findThread(
  { pool, tables }: Db,
  threadId: string,
  userId: string,
): Promise<Thread | null> {
  const { rows } = await pool.query<ThreadRow>(
    `SELECT ${COLUMNS} FROM ${tables.threads} WHERE id = $1 AND user_id = $2`,
    [threadId, userId],
  );
  return rows[0] ? toThread(rows[0]) : null;
}

export async function createThread(
  db: Db,
  { threadId, user, title = UNTITLED, metadata = {} }: CreateThreadRequest,
): Promise<Thread> {
  const { rows } = await db.pool.query<ThreadRow>(
    `INSERT INTO ${db.tables.threads} (id, title, user_id, metadata)
       VALUES ($1, $2, $3, $4)
     ON CONFLICT (id) DO NOTHING
     RETURNING ${COLUMNS}`,
    [threadId, title, user.id, toJson(metadata)],
  );
  if (rows[0]) return toThread(rows[0]);
  const existing = await findThread(db, threadId, user.id);
  if (!existing) throw forbidden();
  return existing;
}

export async function updateThread(
  { pool, tables }: Db,
  { threadId, user, title, metadata = {} }: UpdateThreadRequest,
): Promise<Thread> {
  // `updated_at` stays: a new name is no new message.
  const { rows } = await pool.query<ThreadRow>(
    `UPDATE ${tables.threads}
       SET title = COALESCE($3, title),
           metadata = COALESCE(metadata, '{}'::jsonb) || $4::jsonb
       WHERE id = $1 AND user_id = $2
       RETURNING ${COLUMNS}`,
    [threadId, user.id, title ?? null, toJson(metadata)],
  );
  if (!rows[0]) throw threadNotFound();
  return toThread(rows[0]);
}

/** Removes the thread and everything that was said in it. */
export async function deleteThread(
  db: Db,
  threadId: string,
  userId: string,
): Promise<void> {
  const { tables } = db;
  await inTransaction(db, async (client) => {
    // First, so that a run being saved either is seen below or finds no thread.
    // Its messages and context go with it.
    const { rowCount } = await client.query(
      `DELETE FROM ${tables.threads} WHERE id = $1 AND user_id = $2`,
      [threadId, userId],
    );
    if (!rowCount) throw threadNotFound();
    for (const table of [tables.runs, tables.runState, tables.runEvents]) {
      await client.query(`DELETE FROM ${table} WHERE thread_id = $1`, [
        threadId,
      ]);
    }
  });
}
