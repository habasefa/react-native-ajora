import type { Message } from "../../../ag-ui";
import { toShownMessages } from "../shown-messages";

const call = (id: string) => ({
  id,
  type: "function" as const,
  function: { name: "search", arguments: "{}" },
});
const thought = (id: string, content: string, metadata = {}): Message => ({
  id,
  role: "reasoning",
  content,
  metadata,
});
const question: Message = { id: "q", role: "user", content: "Why?" };
const answer: Message = { id: "a", role: "assistant", content: "Because." };

describe("toShownMessages", () => {
  it("shows what the agent thought with the answer, in as many steps as it took", () => {
    const messages = [
      question,
      thought("r1", "One.", { title: "Plan", startedAt: 1, endedAt: 2 }),
      thought("r2", "Two.", { startedAt: 3, endedAt: 4 }),
      answer,
    ];
    expect(toShownMessages(messages)).toEqual([
      question,
      {
        ...answer,
        thinking: { title: "Plan", text: "One.\n\nTwo.", startedAt: 1, endedAt: 4 },
      },
    ]);
    expect(answer).not.toHaveProperty("thinking");
  });

  it("keeps an unchanged answer the same object, so that it is not drawn again", () => {
    const messages = [question, thought("r", "One."), answer];
    const [, shown] = toShownMessages(messages);
    expect(toShownMessages([...messages, question])[1]).toBe(shown);
    expect(toShownMessages([question, thought("r", "Two."), answer])[1]).not.toBe(shown);
  });

  it("leaves out reasoning without an answer, and does not give it to a later one", () => {
    expect(toShownMessages([question, thought("r", "One.")])).toEqual([question]);
    const next: Message = { id: "q2", role: "user", content: "Go on" };
    expect(
      toShownMessages([question, thought("r", "One."), next, answer]),
    ).toEqual([question, next, answer]);
  });

  it("leaves out what subagents say", () => {
    const helper = { subagentRunId: "s" };
    const messages = [
      question,
      { ...thought("r", "Mine to do."), ...helper },
      { ...answer, id: "s1", ...helper },
      answer,
    ];
    expect(toShownMessages(messages)).toEqual([question, answer]);
  });

  it("keeps the thoughts, text and tool calls that came before a tool result", () => {
    const messages: Message[] = [
      thought("r", "One."),
      { id: "a", role: "assistant", content: "Let me check.", toolCalls: [call("1")] },
      { id: "t", role: "tool", toolCallId: "1", content: "found" },
      { id: "a", role: "assistant", toolCalls: [call("2")] },
    ];
    expect(toShownMessages(messages)).toEqual([
      {
        id: "a",
        role: "assistant",
        content: "Let me check.",
        thinking: { text: "One." },
        toolCalls: [call("1"), call("2")],
      },
      messages[2],
    ]);
  });
});
