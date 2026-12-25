import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { Pool } from "pg";

/** An empty database of its own for a test, and what removes it. */
export function createTestSchema(): Promise<{
  pool: Pool;
  drop: () => Promise<void>;
}> {
  const { TEST_DATABASE_URL } = process.env;
  return TEST_DATABASE_URL ? onServer(TEST_DATABASE_URL) : inProcess();
}

async function onServer(connectionString: string) {
  const schema = `test_${randomUUID().replaceAll("-", "")}`;
  const pool = new Pool({
    connectionString,
    options: `-c search_path=${schema}`,
  });
  await pool.query(`CREATE SCHEMA ${schema}`);
  const drop = async () => {
    await pool.query(`DROP SCHEMA ${schema} CASCADE`);
    await pool.end();
  };
  return { pool, drop };
}

/** What the server uses of a `Pool`, on PGlite's only connection. */
async function inProcess() {
  const database = await PGlite.create();
  const query = async (sql: string, params?: unknown[]) => {
    // Only `exec` takes several statements, only `query` takes parameters.
    const result = params
      ? await database.query(sql, params)
      : (await database.exec(sql)).at(-1);
    const rows = result?.rows ?? [];
    return { rows, rowCount: result?.affectedRows || rows.length };
  };
  let free: Promise<unknown> = Promise.resolve();
  const exclusively = <T>(work: () => Promise<T>): Promise<T> => {
    const done = free.then(work);
    free = done.catch(() => {});
    return done;
  };
  const connect = () =>
    new Promise((resolve) => {
      void exclusively(
        () =>
          new Promise<void>((release) => {
            resolve({ query, release: () => release() });
          }),
      );
    });
  const pool = {
    query: (sql: string, params?: unknown[]) =>
      exclusively(() => query(sql, params)),
    connect,
  } as unknown as Pool;
  return { pool, drop: () => database.close() };
}
