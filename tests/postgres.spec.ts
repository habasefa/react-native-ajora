import { EventType, verifyEvents } from "@ag-ui/client";
import { PostgresAgentRunner } from "@ajora/postgres";
import type { Pool } from "pg";
import { from, lastValueFrom, toArray } from "rxjs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  answer,
  collect,
  say,
  ScriptedAgent,
  start,
  talkUntilStopped,
  text,
  until,
} from "./scripted-agent";
import { createTestSchema } from "./test-schema";

const user = { id: "7" };
const threadId = "t";

let pool: Pool;
let drop: () => Promise<void>;
let runner: PostgresAgentRunner;

beforeAll(async () => {
  ({ pool, drop } = await createTestSchema());
  runner = new PostgresAgentRunner({ pool });
  await runner.migrate();
});
afterAll(async () => {
  await runner.shutdown();
  await drop();
});
beforeEach(async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  await pool.query("DELETE FROM ajora_threads");
  await pool.query("DELETE FROM ajora_agent_runs");
  await pool.query("DELETE FROM ajora_run_state");
  await pool.query("DELETE FROM ajora_run_events");
});
afterEach(() => vi.restoreAllMocks());

const history = async (over = {}) =>
  runner.getHistory({ threadId, user, ...over });
const contents = async () =>
  (await history()).messages.map(({ content }) => content);
const count = async (table: string) => {
  const { rows } = await pool.query<{ n: string }>(
    `SELECT COUNT(*) AS n FROM ajora_${table}`,
  );
  return Number(rows[0].n);
};

/** A server that can lose its database at once, as when it is killed. */
function mortalServer() {
  let isDead = false;
  const guard =
    <A extends unknown[], T>(work: (...args: A) => Promise<T>) =>
    (...args: A) =>
      isDead ? new Promise<T>(() => {}) : work(...args);
  const mortalPool = {
    query: guard((sql: string, params?: unknown[]) => pool.query(sql, params)),
    connect: guard(() => pool.connect()),
  } as unknown as Pool;
  const kill = async () => {
    isDead = true;
    await pool.query(
      `UPDATE ajora_run_state SET lease_expires_at = NOW() - INTERVAL '1 s'`,
    );
  };
  return { server: new PostgresAgentRunner({ pool: mortalPool }), kill };
}

describe("when a server dies while it answers", () => {
  const dieAfter = async (words: string) => {
    const { server, kill } = mortalServer();
    const run = await start(server, talkUntilStopped(words), { runId: "r1" });
    await until(async () => (await count("run_events")) > 0, "the log");
    return { run, kill };
  };

  it("keeps the question and what was said", async () => {
    const { kill } = await dieAfter("Half an answer");
    await kill();
    expect(await contents()).toEqual(["Hi", "Half an answer"]);
    expect(await count("agent_runs")).toBe(1);
    // Reading again saves nothing twice.
    await history();
    expect(await count("agent_runs")).toBe(1);
  });

  it("gives them to the model when the user just goes on", async () => {
    const { kill } = await dieAfter("Half an answer");
    await kill();
    const { agent } = await answer(runner, { runId: "r2" });
    expect(agent.input!.messages.map(({ content }) => content)).toEqual([
      "Hi",
      "Half an answer",
      "Hi",
    ]);
  });

  it("tells whoever had rejoined", async () => {
    const { kill } = await dieAfter("Half");
    const joined = collect(await runner.connect({ threadId, user }));
    await until(() => text(joined.events) === "Half", "the first words");
    await kill();
    const events = await joined.done;
    expect(events.at(-1)).toMatchObject({
      type: EventType.RUN_ERROR,
      code: "INCOMPLETE_STREAM",
    });
    await lastValueFrom(from(events).pipe(verifyEvents(false), toArray()));
  });
});

it("ends rejoined streams when their server shuts down", async () => {
  const run = await start(runner, talkUntilStopped("…"), { runId: "r1" });
  const other = new PostgresAgentRunner({ pool });
  const joined = collect(await other.connect({ threadId, user }));
  await other.shutdown();
  expect((await joined.done).at(-1)).toMatchObject({ code: "503" });
  expect(await runner.isRunning({ threadId })).toBe(true);
  await runner.stop({ threadId, user });
  await run.done;
});

it("stops a stateless run when the app leaves", async () => {
  let signal: AbortSignal | undefined;
  const agent = new ScriptedAgent((_emit, own) => {
    signal = own;
    return new Promise(() => {});
  });
  const forwardedProps = { stateless: true };
  const input = { threadId, runId: "r1", messages: [], tools: [], context: [] };
  const events = await runner.run({
    agentId: "a",
    threadId,
    user,
    agent,
    input: { ...input, forwardedProps },
  });
  const subscription = events.subscribe();
  await until(() => signal !== undefined, "the agent");
  expect(signal!.aborted).toBe(false);
  subscription.unsubscribe();
  expect(signal!.aborted).toBe(true);
});

it("clears the log of finished runs, not of one that died", async () => {
  const log = (runId: string, thread: string, age: string) =>
    pool.query(
      `INSERT INTO ajora_run_events (run_id, seq, thread_id, events, created_at)
         VALUES ($1, 1, $2, '[]', NOW() - $3::interval)`,
      [runId, thread, age],
    );
  await log("done", "a", "1 hour");
  await log("dead", "b", "1 hour");
  await log("recent", "c", "1 minute");
  await pool.query(
    `INSERT INTO ajora_run_state (thread_id, is_running, current_run_id)
       VALUES ('b', true, 'dead'), ('a', false, 'done')`,
  );
  // The first run of a server that ends is what clears.
  const other = new PostgresAgentRunner({ pool });
  await answer(other, { runId: "r1" });
  const ids = async () => {
    const { rows } = await pool.query<{ run_id: string }>(
      `SELECT DISTINCT run_id FROM ajora_run_events ORDER BY run_id`,
    );
    return rows.map((row) => row.run_id);
  };
  await until(async () => !(await ids()).includes("done"), "the clearing");
  expect(await ids()).toEqual(["dead", "r1", "recent"]);
});

it("remembers both when a stopped run is saved after the next one", async () => {
  const other = new PostgresAgentRunner({ pool });
  let end!: () => void;
  const first = await start(
    runner,
    async (emit) => {
      say(emit, "a1", "First");
      await new Promise<void>((resolve) => (end = resolve));
    },
    { runId: "r1" },
  );
  await until(() => text(first.events) === "First", "the first words");
  // As if its server were slow to notice the stop.
  await pool.query(`UPDATE ajora_run_state SET is_running = false`);
  await answer(other, { runId: "r2" }, "Second");
  end();
  await first.done;
  const { agent } = await answer(other, { runId: "r3" });
  expect(agent.input!.messages.map(({ content }) => content)).toEqual(
    expect.arrayContaining(["First", "Second"]),
  );
  await other.shutdown();
});

describe("history", () => {
  const addRun = (
    runId: string,
    messages: object[],
    { userId = "7" as string | null, events = [] as object[] } = {},
  ) =>
    pool.query(
      `INSERT INTO ajora_agent_runs
         (thread_id, user_id, run_id, events, input, version)
         VALUES ('t', $1, $2, $3, $4, 1)`,
      [userId, runId, JSON.stringify(events), JSON.stringify({ messages })],
    );

  it("takes in a long chat from before, and later runs of any server", async () => {
    await runner.createThread({ threadId, user });
    // Each run repeats the whole chat, as older apps sent it.
    const chat: object[] = [];
    for (let i = 1; i <= 45; i += 1) {
      chat.push({ id: `u${i}`, role: "user", content: `${i}` });
      await addRun(`old-${i}`, chat);
    }
    const page = await history({ limit: 10 });
    expect(page.messages.map(({ id }) => id)).toEqual(
      Array.from({ length: 10 }, (_, i) => `u${i + 36}`),
    );
    expect(page.hasMore).toBe(true);
    await addRun("late", [{ id: "new", role: "user", content: "x" }]);
    expect((await history({ limit: 1 })).messages[0].id).toBe("new");
    expect((await history({ limit: 200 })).messages).toHaveLength(46);
  });

  it("takes in a run saved after the clock was set back", async () => {
    await answer(runner, { runId: "r1" });
    await history();
    await addRun("r2", [{ id: "new", role: "user", content: "x" }]);
    await pool.query(
      `UPDATE ajora_agent_runs SET created_at = NOW() - INTERVAL '1 hour'
         WHERE run_id = 'r2'`,
    );
    expect((await history()).messages.at(-1)!.id).toBe("new");
  });

  it("reads chats stored in the formats of before AG-UI 1.0", async () => {
    const value = "https://files.example.com/7/leaf.png";
    const photo = { type: "binary", mimeType: "image/png", url: value };
    const own = { isOwnImage: () => true, isStorageUrl: () => true };
    const reader = new PostgresAgentRunner({ pool, images: own });
    await reader.createThread({ threadId, user });
    await addRun("old", [{ id: "u", role: "user", content: [photo] }], {
      events: [
        { type: "THINKING_START" },
        { type: "THINKING_TEXT_MESSAGE_START" },
        { type: "THINKING_TEXT_MESSAGE_CONTENT", delta: "Hm" },
        { type: "THINKING_TEXT_MESSAGE_END" },
        { type: "THINKING_END" },
        { type: "TEXT_MESSAGE_START", messageId: "a", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "a", delta: "A leaf." },
        { type: "TEXT_MESSAGE_END", messageId: "a" },
      ],
    });
    const source = { type: "url", value, mimeType: "image/png" };
    const { messages } = await reader.getHistory({ threadId, user });
    expect(messages).toMatchObject([
      { id: "u", content: [{ type: "image", source }] },
      { id: "a", content: "A leaf.", thinking: { text: "Hm" } },
    ]);
    const { agent } = await answer(reader, { runId: "r2" });
    expect(agent.input!.messages[0].content).toEqual([
      { type: "image", source },
    ]);
  });

  it("does not show runs without an owner", async () => {
    await runner.createThread({ threadId, user });
    await addRun("r", [{ id: "u", role: "user", content: "?" }], {
      userId: null,
    });
    expect((await history()).messages).toEqual([]);
  });

  it("reads no runs once they are taken in", async () => {
    for (let i = 0; i < 3; i += 1) await answer(runner, { runId: `r${i}` });
    await history();
    const query = vi.spyOn(pool, "query");
    const connect = vi.spyOn(pool, "connect");
    await history({ limit: 2 });
    const statements = query.mock.calls.map(([sql]) => String(sql));
    // `pool.query` of pg calls it with a callback; a transaction does not.
    const calls = connect.mock.calls as unknown[][];
    expect(calls.filter((args) => args.length === 0)).toEqual([]);
    expect(statements.some((sql) => /events,\s*input/.test(sql))).toBe(false);
    expect(statements.length).toBeLessThanOrEqual(5);
  });

  it("gives several readers at once the same messages", async () => {
    for (let i = 0; i < 5; i += 1) await answer(runner, { runId: `r${i}` });
    const pages = await Promise.all(Array.from({ length: 8 }, () => history()));
    for (const page of pages) expect(page).toEqual(pages[0]);
    expect(pages[0].messages).toHaveLength(10);
  });
});

it("stores text that Postgres cannot hold as JSON", async () => {
  const run = await start(
    runner,
    (emit) => {
      emit({
        type: EventType.TOOL_CALL_START,
        toolCallId: "c",
        toolCallName: "read",
      });
      emit({ type: EventType.TOOL_CALL_END, toolCallId: "c" });
      emit({
        type: EventType.TOOL_CALL_RESULT,
        messageId: "r",
        toolCallId: "c",
        content: "a\0b \ud83d",
      });
      say(emit, "a", "Read it");
    },
    { runId: "r1" },
  );
  await run.done;
  expect(run.events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  expect(await contents()).toContain("ab \ufffd");
});
