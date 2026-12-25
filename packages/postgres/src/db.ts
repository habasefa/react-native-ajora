import type { Pool, PoolClient } from "pg";

export const DEFAULT_TABLE_PREFIX = "ajora_";

export interface TableNames {
  threads: string;
  runs: string;
  runState: string;
  runEvents: string;
  messages: string;
  threadContexts: string;
  schemaVersion: string;
}

/** A pool and the tables this server owns in it. */
export interface Db {
  pool: Pool;
  prefix: string;
  tables: TableNames;
}

/**
 * The prefix goes into SQL as is, so only plain lowercase identifiers are
 * accepted. The limit keeps every index name within Postgres' 63 bytes.
 */
const PREFIX_PATTERN = /^[a-z_][a-z0-9_]{0,31}$/;

export function createDb(pool: Pool, prefix = DEFAULT_TABLE_PREFIX): Db {
  if (!PREFIX_PATTERN.test(prefix)) {
    throw new Error(
      "tablePrefix must be 1 to 32 lowercase letters, digits or underscores, and not start with a digit",
    );
  }
  return {
    pool,
    prefix,
    tables: {
      threads: `${prefix}threads`,
      runs: `${prefix}agent_runs`,
      runState: `${prefix}run_state`,
      runEvents: `${prefix}run_events`,
      messages: `${prefix}thread_messages`,
      threadContexts: `${prefix}thread_contexts`,
      schemaVersion: `${prefix}schema_version`,
    },
  };
}

interface Migration {
  version: number;
  /** The tables it creates, given the version before it. */
  creates: (tables: TableNames, current: number) => string[];
  run: (client: PoolClient, db: Db) => Promise<unknown>;
}

/**
 * Applied in order, each once. Never change one that was released; add the
 * next. The first is 5 because 1 to 4 were used before this server was public:
 * such a database keeps its tables and gains only what is missing.
 */
const MIGRATIONS: Migration[] = [
  {
    version: 5,
    creates: ({ schemaVersion: _, ...tables }, current) =>
      current === 0
        ? Object.values(tables)
        : [tables.messages, tables.runEvents],
    run: (client, { prefix, tables }) =>
      client.query(`
        CREATE TABLE IF NOT EXISTS ${tables.threads} (
          id TEXT PRIMARY KEY,
          title TEXT NOT NULL,
          user_id TEXT,
          metadata JSONB,
          created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
          updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${tables.runs} (
          id SERIAL PRIMARY KEY,
          thread_id TEXT NOT NULL,
          user_id TEXT,
          run_id TEXT NOT NULL UNIQUE,
          parent_run_id TEXT,
          events JSONB NOT NULL,
          input JSONB NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
          version INTEGER NOT NULL
        );
        CREATE TABLE IF NOT EXISTS ${tables.runState} (
          thread_id TEXT PRIMARY KEY,
          is_running BOOLEAN DEFAULT FALSE,
          current_run_id TEXT,
          updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
          lease_expires_at TIMESTAMPTZ
        );
        CREATE TABLE IF NOT EXISTS ${tables.threadContexts} (
          thread_id TEXT PRIMARY KEY
            REFERENCES ${tables.threads}(id) ON DELETE CASCADE,
          user_id TEXT NOT NULL,
          through_run_id TEXT NOT NULL,
          context_version INTEGER NOT NULL,
          token_budget INTEGER NOT NULL,
          token_count INTEGER NOT NULL,
          messages JSONB NOT NULL,
          stats JSONB NOT NULL DEFAULT '{}'::jsonb,
          updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
        );
        ALTER TABLE ${tables.runState}
          ADD COLUMN IF NOT EXISTS lease_expires_at TIMESTAMPTZ,
          ADD COLUMN IF NOT EXISTS stopped_run_id TEXT;
        -- The thread's messages, copied from its runs so that a page can be
        -- read without them. indexed_run is the last run that was copied.
        ALTER TABLE ${tables.threads}
          ADD COLUMN IF NOT EXISTS indexed_run BIGINT DEFAULT 0 NOT NULL;
        CREATE TABLE ${tables.messages} (
          thread_id TEXT NOT NULL
            REFERENCES ${tables.threads}(id) ON DELETE CASCADE,
          position INTEGER NOT NULL,
          message_id TEXT NOT NULL,
          generated BOOLEAN NOT NULL,
          message JSONB NOT NULL,
          PRIMARY KEY (thread_id, position),
          UNIQUE (thread_id, message_id)
        );
        -- What live runs have said so far. Rows go once the run is over.
        CREATE TABLE ${tables.runEvents} (
          run_id TEXT NOT NULL,
          seq INTEGER NOT NULL,
          thread_id TEXT NOT NULL,
          events JSONB NOT NULL,
          created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
          PRIMARY KEY (run_id, seq)
        );
        CREATE INDEX IF NOT EXISTS idx_${prefix}events_by_age
          ON ${tables.runEvents}(created_at);
        CREATE INDEX IF NOT EXISTS idx_${prefix}events_by_thread
          ON ${tables.runEvents}(thread_id);
        CREATE INDEX IF NOT EXISTS idx_${prefix}runs_by_thread
          ON ${tables.runs}(thread_id, created_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS idx_${prefix}threads_by_user
          ON ${tables.threads}(user_id, updated_at DESC, id DESC);
      `),
  },
];

export const SCHEMA_VERSION = MIGRATIONS[MIGRATIONS.length - 1].version;

/**
 * Creates or updates the tables: all of it or nothing. Safe to run from
 * several processes at once; run it on deploy or before the server starts.
 */
export async function migrate(db: Db): Promise<void> {
  const { schemaVersion } = db.tables;
  await inTransaction(db, async (client) => {
    await client.query("SELECT pg_advisory_xact_lock(hashtext($1))", [
      schemaVersion,
    ]);
    await client.query(`
      CREATE TABLE IF NOT EXISTS ${schemaVersion} (
        version INTEGER PRIMARY KEY,
        applied_at TIMESTAMPTZ DEFAULT NOW() NOT NULL
      )
    `);
    const { rows } = await client.query<{ version: number | null }>(
      `SELECT MAX(version) AS version FROM ${schemaVersion}`,
    );
    const current = rows[0]?.version ?? 0;
    for (const { version, creates, run } of MIGRATIONS) {
      if (version <= current) continue;
      await assertFree(client, creates(db.tables, current));
      await run(client, db);
      await client.query(`INSERT INTO ${schemaVersion} (version) VALUES ($1)`, [
        version,
      ]);
    }
  });
}

/** Another program's table would be taken for ours, and fail much later. */
async function assertFree(client: PoolClient, names: string[]): Promise<void> {
  const { rows } = await client.query<{ name: string }>(
    `SELECT name FROM unnest($1::text[]) AS name
       WHERE to_regclass(name) IS NOT NULL`,
    [names],
  );
  if (rows.length === 0) return;
  const taken = rows.map(({ name }) => name).join(", ");
  throw new Error(
    `The database already has tables that Ajora did not create: ${taken}. Choose another tablePrefix.`,
  );
}

export async function inTransaction<T>(
  db: Db,
  work: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const client = await db.pool.connect();
  let broken: Error | undefined;
  try {
    await client.query("BEGIN");
    const result = await work(client);
    await client.query("COMMIT");
    return result;
  } catch (error) {
    await client.query("ROLLBACK").catch((rollbackError: Error) => {
      broken = rollbackError;
    });
    throw error;
  } finally {
    // A connection that could not roll back must not return to the pool.
    client.release(broken);
  }
}

/** Postgres refuses NUL characters and halves of emoji in JSON. */
export const toJson = (value: unknown): string =>
  JSON.stringify(value, (_key, item: unknown) =>
    typeof item === "string" ? item.replaceAll("\0", "").toWellFormed() : item,
  );
