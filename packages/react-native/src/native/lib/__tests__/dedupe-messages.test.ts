import type { Message } from "@ag-ui/core";
import { describe, expect, it } from "vitest";

import { dedupeMessagesById } from "../dedupe-messages";

const call = (id: string) => ({
  id,
  type: "function" as const,
  function: { name: "search", arguments: "{}" },
});

describe("dedupeMessagesById", () => {
  it("keeps the text and tool calls that came before a tool result", () => {
    const messages: Message[] = [
      { id: "a", role: "assistant", content: "Let me check.", toolCalls: [call("1")] },
      { id: "t", role: "tool", toolCallId: "1", content: "found" },
      { id: "a", role: "assistant", toolCalls: [call("2")] },
    ];
    expect(dedupeMessagesById(messages)).toEqual([
      {
        id: "a",
        role: "assistant",
        content: "Let me check.",
        toolCalls: [call("1"), call("2")],
      },
      messages[1],
    ]);
  });

  it("returns a message that has every part as it is", () => {
    const latest: Message = { id: "a", role: "assistant", content: "Hello" };
    const messages: Message[] = [
      { id: "a", role: "assistant", content: "Hel" },
      latest,
    ];
    expect(dedupeMessagesById(messages)[0]).toBe(latest);
  });
});
