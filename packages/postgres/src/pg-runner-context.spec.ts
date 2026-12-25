import { expect, it, vi, type Mock } from "vitest";
import {
  EventType,
  type AbstractAgent,
  type AgentSubscriber,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import type { Pool } from "pg";
import { lastValueFrom, toArray } from "rxjs";
import { CONTEXT_VERSION } from "@ajora/server/runner";
import type { AgentRunnerRunRequest } from "@ajora/server";
import { PostgresAgentRunner } from "./pg-runner";

function buildPool(storedContext?: Record<string, unknown>) {
  const pool = {
    query: vi.fn((sql: string): unknown => {
      const text = sql.toLowerCase();
      if (text.includes("for no key update")) {
        return Promise.resolve({ rows: [{}], rowCount: 1 });
      }
      if (text === "rollback") return Promise.resolve();
      if (text.includes("limit 2")) {
        const ids = ["run-current", "run-parent"];
        return { rows: ids.map((run_id) => ({ run_id })), rowCount: 2 };
      }
      if (text.includes("from ajora_threads where id =")) {
        return {
          rows: [{ user_id: "7", title: "Existing thread" }],
          rowCount: 1,
        };
      }
      if (
        text.includes("select events, input") &&
        text.includes("from ajora_agent_runs")
      ) {
        return {
          rows: [
            {
              run_id: "run-parent",
              user_id: 7,
              events: [
                {
                  type: EventType.TEXT_MESSAGE_START,
                  messageId: "a1",
                  role: "assistant",
                },
                {
                  type: EventType.TEXT_MESSAGE_CONTENT,
                  messageId: "a1",
                  delta: "canonical answer",
                },
                { type: EventType.TEXT_MESSAGE_END, messageId: "a1" },
              ],
              input: {
                threadId: "thread-1",
                runId: "run-parent",
                messages: [
                  {
                    id: "u1",
                    role: "user",
                    content: "canonical question",
                  },
                ],
                tools: [],
                context: [],
              },
              created_at: new Date("2024-01-01T00:00:00Z"),
            },
          ],
          rowCount: 1,
        };
      }
      if (text.includes("from ajora_thread_contexts")) {
        return storedContext
          ? { rows: [storedContext], rowCount: 1 }
          : { rows: [], rowCount: 0 };
      }
      if (text.includes("insert into ajora_run_state")) {
        return { rows: [], rowCount: 1 };
      }
      if (
        text.includes("select run_id from ajora_agent_runs") &&
        text.includes("order by created_at desc")
      ) {
        return { rows: [{ run_id: "run-parent" }], rowCount: 1 };
      }
      if (text.includes("select id, metadata from ajora_threads")) {
        return { rows: [{ id: "thread-1", metadata: {} }], rowCount: 1 };
      }
      if (text.includes("select title from ajora_threads")) {
        return {
          rows: [{ title: "Existing thread" }],
          rowCount: 1,
        };
      }
      return { rows: [], rowCount: 1 };
    }),
    connect: vi.fn(() => ({ query: pool.query, release: vi.fn() })),
  };
  return pool as unknown as Pool;
}

function buildRequest(
  rawMessages: Message[],
  runAgent: AbstractAgent["runAgent"],
): {
  request: AgentRunnerRunRequest;
  setMessages: Mock;
} {
  const input: RunAgentInput = {
    threadId: "thread-1",
    runId: "run-current",
    messages: rawMessages,
    tools: [],
    context: [],
    forwardedProps: {},
  };
  const setMessages = vi.fn();
  return {
    request: {
      threadId: "thread-1",
      input,
      agentId: "study",
      user: { id: "7" },
      agent: {
        setMessages,
        runAgent,
        abortRun: vi.fn(),
      } as unknown as AbstractAgent,
    },
    setMessages,
  };
}

it("passes compact canonical context to the agent and persists raw display input", async () => {
  const rawMessages = [
    { id: "u1", role: "user", content: "tampered question" },
    { id: "a1", role: "assistant", content: "tampered answer" },
    { id: "u2", role: "user", content: "current question" },
  ] as Message[];
  const runAgent = vi.fn<AbstractAgent["runAgent"]>(
    (_parameters, subscriber) => {
      const emit = (event: BaseEvent) => {
        void subscriber?.onEvent?.({
          event,
        } as Parameters<NonNullable<AgentSubscriber["onEvent"]>>[0]);
      };
      emit({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "a2",
        role: "assistant",
      } as BaseEvent);
      emit({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "a2",
        delta: "current answer",
      } as BaseEvent);
      emit({
        type: EventType.TEXT_MESSAGE_END,
        messageId: "a2",
      } as BaseEvent);
      return Promise.resolve({ result: null, newMessages: [] });
    },
  );
  const pool = buildPool() as unknown as Pool & { query: Mock };
  const runner = new PostgresAgentRunner({ pool });
  const { request, setMessages } = buildRequest(rawMessages, runAgent);

  await lastValueFrom((await runner.run(request)).pipe(toArray()));

  const expectedContext = [
    { id: "u1", role: "user", content: "canonical question" },
    { id: "a1", role: "assistant", content: "canonical answer" },
    { id: "u2", role: "user", content: "current question" },
  ];
  expect(setMessages).toHaveBeenCalledWith(expectedContext);
  expect(setMessages.mock.invocationCallOrder[0]).toBeLessThan(
    runAgent.mock.invocationCallOrder[0],
  );

  const calls = pool.query.mock.calls as Array<[string, unknown[]]>;
  const insertCall = calls.find(([sql]) =>
    sql.includes("INSERT INTO ajora_agent_runs"),
  );
  expect(insertCall).toBeDefined();
  const persistedInput = JSON.parse(String(insertCall?.[1][5])) as {
    messages: Message[];
  };
  expect(persistedInput.messages).toEqual(rawMessages);

  const contextUpsert = calls.find(([sql]) =>
    sql.includes("INSERT INTO ajora_thread_contexts"),
  );
  expect(contextUpsert).toBeDefined();
  expect(contextUpsert?.[1][2]).toBe("run-current");

  const contextMessages = JSON.parse(
    String(contextUpsert?.[1][6]),
  ) as Message[];
  expect(contextMessages.slice(0, 3).map((message) => message.id)).toEqual([
    "u1",
    "a1",
    "u2",
  ]);
  expect(contextMessages[3]).toEqual(
    expect.objectContaining({
      role: "assistant",
      content: "current answer",
    }),
  );
});

it("uses the stored compacted projection without rebuilding from raw runs", async () => {
  const cachedMessages: Message[] = [
    {
      id: "u1",
      role: "user",
      content: "canonical question",
    },
    {
      id: "a1",
      role: "assistant",
      content: "canonical answer",
    },
  ];
  const pool = buildPool({
    thread_id: "thread-1",
    user_id: 7,
    through_run_id: "run-parent",
    context_version: CONTEXT_VERSION,
    token_budget: 32_000,
    token_count: 20,
    messages: cachedMessages,
    stats: {},
    updated_at: new Date("2024-01-01T00:00:00Z"),
  }) as unknown as Pool & { query: Mock };
  const runner = new PostgresAgentRunner({ pool });
  const runAgent = vi.fn<AbstractAgent["runAgent"]>(() => {
    return Promise.resolve({ result: null, newMessages: [] });
  });
  const { request, setMessages } = buildRequest(
    [
      { id: "u1", role: "user", content: "tampered" },
      { id: "a1", role: "assistant", content: "tampered" },
      { id: "u2", role: "user", content: "current question" },
    ],
    runAgent,
  );

  await lastValueFrom((await runner.run(request)).pipe(toArray()));

  expect(setMessages).toHaveBeenCalledWith([
    ...cachedMessages,
    { id: "u2", role: "user", content: "current question" },
  ]);
  const calls = pool.query.mock.calls as Array<[string, unknown[]]>;
  expect(calls.some(([sql]) => sql.includes("SELECT events, input"))).toBe(
    false,
  );
});

it("persists the answer and what onSave writes after the phone unsubscribes", async () => {
  let finish!: () => void;
  let started!: () => void;
  const running = new Promise<void>((resolve) => {
    started = resolve;
  });
  const gate = new Promise<void>((resolve) => {
    finish = resolve;
  });
  const runAgent = vi.fn(
    async (
      _parameters: unknown,
      subscriber: { onEvent(params: unknown): void },
    ) => {
      started();
      await gate;
      subscriber.onEvent({
        event: {
          type: EventType.TEXT_MESSAGE_START,
          messageId: "answer",
          role: "assistant",
        },
      });
      subscriber.onEvent({
        event: {
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "answer",
          delta: "An answer produced after disconnection.",
        },
      });
      subscriber.onEvent({
        event: { type: EventType.TEXT_MESSAGE_END, messageId: "answer" },
      });
      return { result: null, newMessages: [] };
    },
  );
  const pool = buildPool() as unknown as Pool & { query: Mock };
  const client = {
    query: vi.fn((_sql: string) => Promise.resolve({ rows: [{}] })),
    release: vi.fn(),
  };
  (pool.connect as unknown as Mock).mockResolvedValue(client);
  const onSave = vi.fn((tx: typeof client) => tx.query("INSERT INTO outbox"));
  const runner = new PostgresAgentRunner({
    pool,
    hooks: { onSave: onSave as never },
  });
  const { request } = buildRequest(
    [{ id: "u2", role: "user", content: "Explain the cell cycle" }],
    runAgent,
  );
  const subscription = (await runner.run(request)).subscribe();
  await running;
  subscription.unsubscribe();
  finish();
  for (let attempts = 0; attempts < 100; attempts++) {
    if (client.release.mock.calls.length) break;
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
  const statements = client.query.mock.calls.map(([sql]) => String(sql).trim());
  expect(statements).toEqual([
    "BEGIN",
    expect.stringContaining("FOR NO KEY UPDATE"),
    expect.stringContaining("INSERT INTO ajora_agent_runs"),
    "INSERT INTO outbox",
    "COMMIT",
  ]);
  expect(onSave.mock.calls[0]).toEqual([
    client,
    expect.objectContaining({
      user: { id: "7" },
      agentId: "study",
      title: "Existing thread",
    }),
  ]);
});
