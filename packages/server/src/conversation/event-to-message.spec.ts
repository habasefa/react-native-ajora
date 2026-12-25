import { describe, expect, it } from "vitest";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { eventsToAssistantMessages } from "./event-to-message";

const ev = (e: Record<string, unknown>) => e as unknown as BaseEvent;

describe("eventsToAssistantMessages", () => {
  it("returns an empty array for an empty event log", () => {
    expect(eventsToAssistantMessages([])).toEqual([]);
  });

  it("reconstructs a single assistant message from text events", () => {
    const events: BaseEvent[] = [
      ev({ type: EventType.RUN_STARTED, threadId: "t", runId: "r" }),
      ev({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m1",
        role: "assistant",
      }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m1",
        delta: "Hello",
      }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m1",
        delta: ", world",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
      ev({ type: EventType.RUN_FINISHED, threadId: "t", runId: "r" }),
    ];

    const result = eventsToAssistantMessages(events);

    expect(result).toEqual([
      { id: "m1", role: "assistant", content: "Hello, world" },
    ]);
  });

  it("attaches tool calls to the assistant message via parentMessageId", () => {
    const events: BaseEvent[] = [
      ev({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m1",
        role: "assistant",
      }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m1",
        delta: "Searching...",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
      ev({
        type: EventType.TOOL_CALL_START,
        toolCallId: "tc1",
        toolCallName: "search",
        parentMessageId: "m1",
      }),
      ev({ type: EventType.TOOL_CALL_ARGS, toolCallId: "tc1", delta: '{"q":' }),
      ev({ type: EventType.TOOL_CALL_ARGS, toolCallId: "tc1", delta: '"hi"}' }),
      ev({ type: EventType.TOOL_CALL_END, toolCallId: "tc1" }),
      ev({
        type: EventType.TOOL_CALL_RESULT,
        messageId: "tm1",
        toolCallId: "tc1",
        content: "result-payload",
      }),
    ];

    const result = eventsToAssistantMessages(events);

    expect(result).toHaveLength(2);
    expect(result[0]).toMatchObject({
      id: "m1",
      role: "assistant",
      content: "Searching...",
      toolCalls: [
        {
          id: "tc1",
          type: "function",
          function: { name: "search", arguments: '{"q":"hi"}' },
        },
      ],
    });
    expect(result[1]).toEqual({
      id: "tm1",
      role: "tool",
      content: "result-payload",
      toolCallId: "tc1",
    });
  });

  it("handles multiple distinct assistant messages within one run", () => {
    const events: BaseEvent[] = [
      ev({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m1",
        role: "assistant",
      }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m1",
        delta: "first",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
      ev({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m2",
        role: "assistant",
      }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m2",
        delta: "second",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m2" }),
    ];

    const result = eventsToAssistantMessages(events);
    expect(result).toEqual([
      { id: "m1", role: "assistant", content: "first" },
      { id: "m2", role: "assistant", content: "second" },
    ]);
  });

  it("falls back to lastAssistantId when TOOL_CALL_START has no parentMessageId", () => {
    const events: BaseEvent[] = [
      ev({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "m1",
        role: "assistant",
      }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "m1",
        delta: "pre",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
      ev({
        type: EventType.TOOL_CALL_START,
        toolCallId: "tc1",
        toolCallName: "noop",
      }),
      ev({ type: EventType.TOOL_CALL_END, toolCallId: "tc1" }),
    ];

    const result = eventsToAssistantMessages(events);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      id: "m1",
      toolCalls: [{ id: "tc1" }],
    });
  });

  it("synthesizes a holder message when a tool call appears with no prior assistant text", () => {
    const events: BaseEvent[] = [
      ev({
        type: EventType.TOOL_CALL_START,
        toolCallId: "tc1",
        toolCallName: "orphan",
      }),
      ev({ type: EventType.TOOL_CALL_ARGS, toolCallId: "tc1", delta: "{}" }),
      ev({ type: EventType.TOOL_CALL_END, toolCallId: "tc1" }),
    ];

    const result = eventsToAssistantMessages(events);
    expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({
      role: "assistant",
      toolCalls: [{ id: "tc1", function: { name: "orphan", arguments: "{}" } }],
    });
    expect(result[0].id).toMatch(/^tool-parent-tc1$/);
  });

  it("drops assistant messages that have no content and no tool calls", () => {
    const events: BaseEvent[] = [
      ev({
        type: EventType.TEXT_MESSAGE_START,
        messageId: "empty",
        role: "assistant",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "empty" }),
    ];

    expect(eventsToAssistantMessages(events)).toEqual([]);
  });

  it("skips text messages with non-assistant roles", () => {
    const events: BaseEvent[] = [
      ev({ type: EventType.TEXT_MESSAGE_START, messageId: "u1", role: "user" }),
      ev({
        type: EventType.TEXT_MESSAGE_CONTENT,
        messageId: "u1",
        delta: "should be ignored",
      }),
      ev({ type: EventType.TEXT_MESSAGE_END, messageId: "u1" }),
    ];

    expect(eventsToAssistantMessages(events)).toEqual([]);
  });

  describe("thinking blocks", () => {
    it("attaches a buffered thinking block to the next assistant message", () => {
      const events: BaseEvent[] = [
        ev({
          type: "THINKING_START" as EventType,
          title: "Planning",
          timestamp: 1000,
        }),
        ev({
          type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType,
          delta: "Step one. ",
        }),
        ev({
          type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType,
          delta: "Step two.",
        }),
        ev({ type: "THINKING_END" as EventType, timestamp: 5000 }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "Hello",
        }),
        ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
      ];

      const result = eventsToAssistantMessages(events);
      expect(result).toHaveLength(1);
      expect(result[0]).toMatchObject({
        id: "m1",
        role: "assistant",
        content: "Hello",
        thinking: {
          title: "Planning",
          text: "Step one. Step two.",
          startedAt: 1000,
          endedAt: 5000,
        },
      });
    });

    it("omits timestamps when events do not carry them", () => {
      const events: BaseEvent[] = [
        ev({ type: "THINKING_START" as EventType }),
        ev({
          type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType,
          delta: "hmm",
        }),
        ev({ type: "THINKING_END" as EventType }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "ok",
        }),
      ];

      const result = eventsToAssistantMessages(events);
      // Type the result so the test can read the augmented field directly.
      const thinking = (result[0] as { thinking?: Record<string, unknown> })
        .thinking;
      expect(thinking).toEqual({
        text: "hmm",
        messages: [{ id: expect.any(String) as unknown, text: "hmm" }],
      });
    });

    it("synthesizes a buffer when CONTENT arrives before START", () => {
      const events: BaseEvent[] = [
        ev({
          type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType,
          delta: "stray",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "a",
        }),
      ];

      const result = eventsToAssistantMessages(events);
      const thinking = (result[0] as { thinking?: Record<string, unknown> })
        .thinking;
      expect(thinking).toEqual({
        text: "stray",
        messages: [{ id: expect.any(String) as unknown, text: "stray" }],
      });
    });

    it("merges multi-step thinking into one block before the next assistant", () => {
      const events: BaseEvent[] = [
        ev({ type: "THINKING_START" as EventType, title: "First" }),
        ev({ type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType, delta: "a" }),
        ev({ type: "THINKING_END" as EventType }),
        ev({ type: "THINKING_START" as EventType, title: "Second" }),
        ev({ type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType, delta: "b" }),
        ev({ type: "THINKING_END" as EventType }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "x",
        }),
      ];

      const result = eventsToAssistantMessages(events);
      const thinking = (result[0] as { thinking?: Record<string, unknown> })
        .thinking;
      // Latest title wins; text accumulates across both bursts.
      expect(thinking).toMatchObject({ title: "Second", text: "ab" });
    });

    it("attaches separate thinking blocks to separate assistant messages", () => {
      const events: BaseEvent[] = [
        ev({ type: "THINKING_START" as EventType, title: "A" }),
        ev({
          type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType,
          delta: "first",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "one",
        }),
        ev({ type: EventType.TEXT_MESSAGE_END, messageId: "m1" }),
        ev({ type: "THINKING_START" as EventType, title: "B" }),
        ev({
          type: "THINKING_TEXT_MESSAGE_CONTENT" as EventType,
          delta: "second",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m2",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m2",
          delta: "two",
        }),
      ];

      const result = eventsToAssistantMessages(events);
      expect(result).toHaveLength(2);
      const t0 = (result[0] as { thinking?: Record<string, unknown> }).thinking;
      const t1 = (result[1] as { thinking?: Record<string, unknown> }).thinking;
      expect(t0).toMatchObject({ title: "A", text: "first" });
      expect(t1).toMatchObject({ title: "B", text: "second" });
    });

    it("drops a thinking buffer that has no text content", () => {
      const events: BaseEvent[] = [
        ev({ type: "THINKING_START" as EventType, title: "Empty" }),
        ev({ type: "THINKING_END" as EventType }),
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "x",
        }),
      ];

      const result = eventsToAssistantMessages(events);
      expect((result[0] as { thinking?: unknown }).thinking).toBeUndefined();
    });

    it("does not attach thinking to messages with no thinking events", () => {
      const events: BaseEvent[] = [
        ev({
          type: EventType.TEXT_MESSAGE_START,
          messageId: "m1",
          role: "assistant",
        }),
        ev({
          type: EventType.TEXT_MESSAGE_CONTENT,
          messageId: "m1",
          delta: "hi",
        }),
      ];

      const result = eventsToAssistantMessages(events);
      expect((result[0] as { thinking?: unknown }).thinking).toBeUndefined();
    });
  });
});
