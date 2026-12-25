import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/client";
import { UNTITLED } from "@ajora/server";
import type { Pool } from "pg";
import { createDb, migrate, SCHEMA_VERSION, type Db } from "./db";
import {
  assertThreadOwner,
  ensureThread,
  getLatestRunId,
  getRunState,
  getThreadContext,
  getThreadRuns,
  getThreadTitle,
  abandonRuns,
  renewRunLease,
  saveGeneratedTitle,
  storeRun,
  tryClaimRun,
  tryReleaseRun,
  upsertThreadContext,
} from "./query";
import { createTestSchema } from "../../../tests/test-schema";

/** The tables as they were at version 4, with integer user ids. */
const VERSION_4 = `
  CREATE TABLE old_agent_runs (
    id SERIAL PRIMARY KEY, thread_id TEXT NOT NULL, user_id INTEGER,
    run_id TEXT NOT NULL UNIQUE, parent_run_id TEXT, events JSONB NOT NULL,
    input JSONB NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    version INTEGER NOT NULL);
  CREATE TABLE old_run_state (
    thread_id TEXT PRIMARY KEY, is_running BOOLEAN DEFAULT FALSE,
    current_run_id TEXT, updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL);
  CREATE TABLE old_threads (
    id TEXT PRIMARY KEY, title TEXT NOT NULL, user_id INTEGER, metadata JSONB,
    created_at TIMESTAMPTZ DEFAULT NOW() NOT NULL,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL);
  CREATE TABLE old_thread_contexts (
    thread_id TEXT PRIMARY KEY REFERENCES old_threads(id) ON DELETE CASCADE,
    user_id INTEGER NOT NULL, through_run_id TEXT NOT NULL,
    context_version INTEGER NOT NULL, token_budget INTEGER NOT NULL,
    token_count INTEGER NOT NULL, messages JSONB NOT NULL,
    stats JSONB NOT NULL DEFAULT '{}'::jsonb,
    updated_at TIMESTAMPTZ DEFAULT NOW() NOT NULL);
  CREATE TABLE old_schema_version (
    version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW() NOT NULL);
  INSERT INTO old_schema_version (version) VALUES (4);
  INSERT INTO old_threads (id, title, user_id) VALUES ('kept', 'Kept', 7);
  INSERT INTO old_run_state VALUES ('kept', true, 'dead', NOW());
`;

const input = (runId: string): RunAgentInput => ({
  threadId: "t",
  runId,
  messages: [{ id: `u-${runId}`, role: "user", content: "Hi" }],
  tools: [],
  context: [],
});

const run = (runId: string, over = {}) => ({
  threadId: "t",
  runId,
  userId: "7",
  parentRunId: null,
  input: input(runId),
  events: ["Hel", "lo"].map(
    (delta) =>
      ({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "a",
        delta,
      }) as BaseEvent,
  ),
  ...over,
});

const versionOf = async ({ pool, tables }: Db) => {
  const { rows } = await pool.query<{ version: number }>(
    `SELECT MAX(version) AS version FROM ${tables.schemaVersion}`,
  );
  return rows[0].version;
};

describe.each([
  ["new tables", "ajora_", ""],
  ["tables of version 4", "old_", VERSION_4],
])("on %s", (_name, prefix, before) => {
  let pool: Pool;
  let drop: () => Promise<void>;
  let db: Db;

  beforeAll(async () => {
    ({ pool, drop } = await createTestSchema());
    if (before) await pool.query(before);
    db = createDb(pool, prefix);
    // Several servers may start at once.
    await Promise.all([migrate(db), migrate(db), migrate(db)]);
    await migrate(db);
  });
  afterAll(() => drop());
  beforeEach(async () => {
    const { runs, runState, threads } = db.tables;
    await pool.query(`DELETE FROM ${runs}`);
    await pool.query(`DELETE FROM ${runState} WHERE thread_id = 't'`);
    await pool.query(`DELETE FROM ${threads} WHERE id <> 'kept'`);
  });

  const expireLease = () =>
    pool.query(
      `UPDATE ${db.tables.runState} SET lease_expires_at = NOW() - INTERVAL '1 second'`,
    );
  const claims = async () => {
    const results = await Promise.all(
      Array.from({ length: 10 }, (_, i) => tryClaimRun(db, "t", `run-${i}`)),
    );
    return results.filter(Boolean).length;
  };

  it("is at the current version", async () => {
    expect(await versionOf(db)).toBe(SCHEMA_VERSION);
  });

  it("gives a new thread to exactly one of two users", async () => {
    const results = await Promise.allSettled(
      Array.from({ length: 10 }, (_, i) =>
        ensureThread(db, "t", i % 2 ? "7" : "8"),
      ),
    );
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(5);
    for (const result of results) {
      if (result.status === "rejected") {
        expect(result.reason).toMatchObject({ status: 403 });
      }
    }
  });

  it("lets only the owner in, and nobody into a thread without one", async () => {
    await ensureThread(db, "t", "7");
    await assertThreadOwner(db, "t", "7");
    await assertThreadOwner(db, "not-there-yet", "7");
    await expect(assertThreadOwner(db, "t", "8")).rejects.toMatchObject({
      status: 403,
    });
    await pool.query(`UPDATE ${db.tables.threads} SET user_id = NULL`);
    await expect(assertThreadOwner(db, "t", "7")).rejects.toMatchObject({
      status: 403,
    });
    await expect(ensureThread(db, "t", "7")).rejects.toMatchObject({
      status: 403,
    });
    await pool.query(
      `UPDATE ${db.tables.threads} SET user_id = 7 WHERE id = 'kept'`,
    );
  });

  it("stores runs in order, compacted, for their user only", async () => {
    await ensureThread(db, "t", "7");
    expect(await getLatestRunId(db, "t")).toBeNull();
    for (const id of ["r1", "r2", "r3"]) await storeRun(db, run(id));
    await storeRun(db, run("other", { userId: "8" }));
    const ids = async (limit?: number) =>
      (await getThreadRuns(db, "t", "7", limit)).map((r) => r.input.runId);
    expect(await ids()).toEqual(["r1", "r2", "r3"]);
    expect(await ids(2)).toEqual(["r2", "r3"]);
    expect(await getLatestRunId(db, "t")).toBe("other");
    const [{ events }] = await getThreadRuns(db, "t", "7", 1);
    expect(events).toEqual([expect.objectContaining({ delta: "Hello" })]);
    await expect(storeRun(db, run("r1"))).rejects.toMatchObject({
      code: "23505",
    });
  });

  it("stores nothing when the work in the same transaction fails", async () => {
    await ensureThread(db, "t", "7");
    const fail = () => Promise.reject(new Error("outbox"));
    await expect(storeRun(db, run("r1"), fail)).rejects.toThrow("outbox");
    expect(await getLatestRunId(db, "t")).toBeNull();
    await storeRun(db, run("r1"), async (client) => {
      await client.query(
        `INSERT INTO ${db.tables.threads} (id, title) VALUES ('t2', 'Side')`,
      );
    });
    expect(await getLatestRunId(db, "t")).toBe("r1");
    expect(await getThreadTitle(db, "t2")).toBe("Side");
  });

  it("keeps one context per thread", async () => {
    await ensureThread(db, "t", "7");
    const context = {
      version: 2,
      tokenBudget: 8_000,
      tokenCount: 5,
      messages: input("r1").messages,
    };
    await upsertThreadContext(db, "t", "7", "r1", context, {});
    await upsertThreadContext(db, "t", "7", "r2", context, { dropped: 1 });
    expect(await getThreadContext(db, "t", "7")).toEqual({
      through_run_id: "r2",
      context_version: 2,
      token_budget: 8_000,
      messages: context.messages,
    });
    expect(await getThreadContext(db, "t", "8")).toBeNull();
  });

  it("titles a thread once, keeping its metadata", async () => {
    await ensureThread(db, "t", "7");
    expect(await getThreadTitle(db, "t")).toBe(UNTITLED);
    await pool.query(
      `UPDATE ${db.tables.threads} SET metadata = '{"pinned": true}'`,
    );
    const first = { title: "Sums", metadata: { icon: "plus" } };
    expect(await saveGeneratedTitle(db, "t", first)).toBe(true);
    expect(await saveGeneratedTitle(db, "t", { title: "Late" })).toBe(false);
    const { rows } = await pool.query(
      `SELECT title, metadata FROM ${db.tables.threads} WHERE id = 't'`,
    );
    expect(rows).toEqual([
      { title: "Sums", metadata: { pinned: true, icon: "plus" } },
    ]);
  });

  it("gives a free thread, or an expired lease, to one of many claims", async () => {
    expect(await claims()).toBe(1);
    expect(await claims()).toBe(0);
    await expireLease();
    expect((await getRunState(db, "t")).isRunning).toBe(false);
    expect(await claims()).toBe(1);
  });

  it("renews and releases only for the run that holds the thread", async () => {
    await tryClaimRun(db, "t", "run-1");
    await expireLease();
    expect(await renewRunLease(db, "t", "run-1")).toBe(true);
    expect((await getRunState(db, "t")).isRunning).toBe(true);
    expect(await renewRunLease(db, "t", "run-2")).toBe(false);
    expect(await tryReleaseRun(db, "t", "run-2")).toBe(false);
    await abandonRuns(db, ["run-2"]);
    expect((await getRunState(db, "t")).isRunning).toBe(true);
    await abandonRuns(db, ["run-1", "other"]);
    expect(await getRunState(db, "t")).toMatchObject({
      isRunning: false,
      isAbandoned: true,
    });
    expect(await tryClaimRun(db, "t", "run-2")).toBe(true);
    expect(await tryReleaseRun(db, "t", "run-2")).toBe(true);
  });

  if (before) {
    it("keeps the old chats and frees the ones a dead process held", async () => {
      await ensureThread(db, "kept", "7");
      expect(await getThreadTitle(db, "kept")).toBe("Kept");
      expect((await getRunState(db, "kept")).isRunning).toBe(false);
      expect(await tryClaimRun(db, "kept", "new")).toBe(true);
    });
  }
});

it("leaves nothing behind when a migration fails", async () => {
  const { pool, drop } = await createTestSchema();
  try {
    // A view of this name makes the last statements fail.
    await pool.query("CREATE VIEW ajora_thread_contexts AS SELECT 1 AS id");
    await pool.query("CREATE VIEW ajora_run_state AS SELECT 1 AS id");
    await expect(migrate(createDb(pool))).rejects.toThrow();
    const { rows } = await pool.query(
      "SELECT to_regclass('ajora_threads') AS threads, to_regclass('ajora_schema_version') AS version",
    );
    expect(rows).toEqual([{ threads: null, version: null }]);
  } finally {
    await drop();
  }
});

it.each(["Ajora_", "1a_", "a-b_", "a;drop table x", "", "a".repeat(33)])(
  "refuses the table prefix %j",
  (prefix) => {
    expect(() => createDb({} as Pool, prefix)).toThrow("tablePrefix");
  },
);

it.each([
  ["a new database", "", "ajora_threads"],
  [
    "one from before this package",
    `CREATE TABLE ajora_schema_version
       (version INTEGER PRIMARY KEY, applied_at TIMESTAMPTZ DEFAULT NOW());
     INSERT INTO ajora_schema_version (version) VALUES (3);`,
    "ajora_thread_messages",
  ],
])("does not take the table of another program in %s", async (_, sql, name) => {
  const { pool, drop } = await createTestSchema();
  try {
    await pool.query(`${sql} CREATE TABLE ${name} (id INTEGER)`);
    await expect(migrate(createDb(pool))).rejects.toThrow(name);
    await migrate(createDb(pool, "other_"));
  } finally {
    await drop();
  }
});
