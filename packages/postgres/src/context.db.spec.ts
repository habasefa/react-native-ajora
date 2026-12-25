import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import {
  EventType,
  type AbstractAgent,
  type AgentSubscriber,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import type { Pool as PgPool } from "pg";
import { lastValueFrom, toArray } from "rxjs";
import { CONTEXT_VERSION, countMessages } from "@ajora/server/runner";
import { PostgresAgentRunner } from "./pg-runner";
import { createTestSchema } from "../../../tests/test-schema";

describe("Postgres context acceptance", () => {
  const threadId = `context-e2e-${Date.now()}`;
  const user = { id: "42" };
  const contextTokenBudget = 2_000;
  let pool: PgPool;
  let drop: () => Promise<void>;
  let runner: PostgresAgentRunner;

  beforeAll(async () => {
    ({ pool, drop } = await createTestSchema());
    runner = new PostgresAgentRunner({ pool, contextTokenBudget });
    await runner.migrate();
  });
  afterAll(() => drop());

  it("survives multi-turn compaction, restart, recall, stale cache, and provider failure", async () => {
    let latestModelMessages: Message[] = [];

    for (let turn = 0; turn < 10; turn += 1) {
      if (turn === 5) {
        // A fresh runner simulates a process restart. Postgres, not memory,
        // must carry the compact projection forward.
        runner = new PostgresAgentRunner({ pool, contextTokenBudget });
      }
      latestModelMessages = await runTurn(turn);
    }

    const contextRow = await pool.query<{
      through_run_id: string;
      context_version: number;
      token_budget: number;
      token_count: number;
      messages: Message[];
    }>(
      `SELECT through_run_id, context_version, token_budget, token_count, messages
         FROM ajora_thread_contexts
        WHERE thread_id = $1 AND user_id = $2`,
      [threadId, user.id],
    );

    expect(contextRow.rows).toHaveLength(1);
    expect(contextRow.rows[0]).toMatchObject({
      through_run_id: "run-9",
      context_version: CONTEXT_VERSION,
      token_budget: contextTokenBudget,
    });
    expect(contextRow.rows[0].token_count).toBeLessThanOrEqual(2_000);
    expect(contextRow.rows[0].messages[0]?.role).toBe("system");
    expect(contextRow.rows[0].messages[0]?.id).toContain(
      "server-context-summary-",
    );
    expect(latestModelMessages.at(-1)).toEqual({
      id: "u-9",
      role: "user",
      content: "question 9",
    });
    expect(countMessages(latestModelMessages)).toBeLessThanOrEqual(2_000);

    const history = await runner.getHistory({
      threadId,
      user,
      limit: 200,
    });
    expect(history.messages).toContainEqual(
      expect.objectContaining({ role: "assistant", content: "answer 9" }),
    );
    expect(
      history.messages.some(
        (message) =>
          message.role === "tool" &&
          String(message.content).includes("secret-detail-0"),
      ),
    ).toBe(true);

    await pool.query(
      `UPDATE ajora_thread_contexts
          SET context_version = 999
        WHERE thread_id = $1`,
      [threadId],
    );
    await runTurn(10);
    const refreshed = await pool.query<{
      through_run_id: string;
      context_version: number;
    }>(
      `SELECT through_run_id, context_version
         FROM ajora_thread_contexts
        WHERE thread_id = $1`,
      [threadId],
    );
    expect(refreshed.rows[0]).toEqual({
      through_run_id: "run-10",
      context_version: CONTEXT_VERSION,
    });

    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await runTurn(11, { failProvider: true });
    expect(logged).toHaveBeenCalledTimes(1);
    logged.mockRestore();
    const afterFailure = await pool.query<{ through_run_id: string }>(
      `SELECT through_run_id
         FROM ajora_thread_contexts
        WHERE thread_id = $1`,
      [threadId],
    );
    expect(afterFailure.rows[0]?.through_run_id).toBe("run-11");
  }, 60_000);

  async function runTurn(
    turn: number,
    options: { failProvider?: boolean } = {},
  ): Promise<Message[]> {
    let modelMessages: Message[] = [];
    const agent = {
      setMessages: vi.fn((messages: Message[]) => {
        modelMessages = messages;
      }),
      abortRun: vi.fn(),
      runAgent: vi.fn(
        (_input: RunAgentInput, subscriber: AgentSubscriber | undefined) => {
          if (options.failProvider) {
            return Promise.reject(new Error("provider unavailable"));
          }
          const emit = (event: BaseEvent) => {
            void subscriber?.onEvent?.({
              event,
            } as Parameters<NonNullable<AgentSubscriber["onEvent"]>>[0]);
          };
          const assistantId = `tool-holder-${turn}`;
          const toolCallId = `tool-${turn}`;
          const toolMessageId = `tool-result-${turn}`;
          emit({
            type: EventType.TEXT_MESSAGE_START,
            messageId: assistantId,
            role: "assistant",
          } as BaseEvent);
          emit({
            type: EventType.TEXT_MESSAGE_END,
            messageId: assistantId,
          } as BaseEvent);
          emit({
            type: EventType.TOOL_CALL_START,
            toolCallId,
            toolCallName: "ragTool",
            parentMessageId: assistantId,
          } as BaseEvent);
          emit({
            type: EventType.TOOL_CALL_ARGS,
            toolCallId,
            delta: JSON.stringify({
              query: `topic ${turn}`,
              limit: 5,
            }),
          } as BaseEvent);
          emit({
            type: EventType.TOOL_CALL_END,
            toolCallId,
          } as BaseEvent);
          emit({
            type: EventType.TOOL_CALL_RESULT,
            messageId: toolMessageId,
            toolCallId,
            role: "tool",
            content: JSON.stringify({
              results: [
                {
                  text: `secret-detail-${turn} ${"text ".repeat(4_000)}`,
                  metadata: {
                    source_book: "Handbook",
                    section: `Unit ${turn}`,
                    page_start: turn + 1,
                  },
                },
              ],
              count: 1,
            }),
          } as BaseEvent);
          emit({
            type: EventType.TEXT_MESSAGE_START,
            messageId: `answer-${turn}`,
            role: "assistant",
          } as BaseEvent);
          emit({
            type: EventType.TEXT_MESSAGE_CONTENT,
            messageId: `answer-${turn}`,
            delta: `answer ${turn}`,
          } as BaseEvent);
          emit({
            type: EventType.TEXT_MESSAGE_END,
            messageId: `answer-${turn}`,
          } as BaseEvent);
          return Promise.resolve({ result: null, newMessages: [] });
        },
      ),
    } as unknown as AbstractAgent;

    const input: RunAgentInput = {
      threadId,
      runId: `run-${turn}`,
      messages: [
        {
          id: `u-${turn}`,
          role: "user",
          content: `question ${turn}`,
        },
      ],
      tools: [],
      context: [],
      forwardedProps: {},
    };
    const request = {
      agentId: "default",
      user,
      threadId,
      input,
      agent,
    };

    await lastValueFrom((await runner.run(request)).pipe(toArray()));
    return modelMessages;
  }
});
