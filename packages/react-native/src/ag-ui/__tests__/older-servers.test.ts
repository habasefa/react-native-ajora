// Servers from before AG-UI 1.0.
import type { BaseEvent, Message } from "..";
import { ProxiedAjoraRuntimeAgent } from "../../core/agent";
import { readMessages } from "../messages";

const START = { type: "RUN_STARTED", threadId: "t", runId: "r" };
const END = { type: "RUN_FINISHED", threadId: "t", runId: "r" };

async function answerWith(...events: object[]) {
  const body = [START, ...events, END]
    .map((event) => `data: ${JSON.stringify(event)}\n\n`)
    .join("");
  vi.stubGlobal("fetch", async () => {
    return new Response(body, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  const agent = new ProxiedAjoraRuntimeAgent({
    runtimeUrl: "https://runtime.example",
    agentId: "a",
  });
  const seen: BaseEvent[] = [];
  agent.subscribe({ onEvent: ({ event }) => void seen.push(event) });
  await agent.runAgent({});
  return { agent, seen };
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("reads their thinking as reasoning, without a warning for each token", async () => {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const { agent } = await answerWith(
    { type: "THINKING_START", title: "Plan" },
    { type: "THINKING_TEXT_MESSAGE_START", timestamp: 1000 },
    { type: "THINKING_TEXT_MESSAGE_CONTENT", delta: "First, " },
    { type: "THINKING_TEXT_MESSAGE_CONTENT", delta: "look." },
    { type: "THINKING_TEXT_MESSAGE_END", timestamp: 3000 },
    { type: "THINKING_END" },
    { type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" },
    { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "Done" },
    { type: "TEXT_MESSAGE_END", messageId: "m" },
  );
  expect(agent.messages).toEqual([
    {
      id: expect.any(String),
      role: "reasoning",
      content: "First, look.",
      metadata: { title: "Plan", startedAt: 1000, endedAt: 3000 },
    },
    { id: "m", role: "assistant", content: "Done" },
  ]);
  expect(warn).not.toHaveBeenCalled();
});

it("reads thinking that was never opened", async () => {
  const { agent } = await answerWith(
    { type: "THINKING_TEXT_MESSAGE_CONTENT", delta: "Hm." },
    { type: "THINKING_END" },
  );
  expect(agent.messages).toMatchObject([{ role: "reasoning", content: "Hm." }]);
});

it("reads their messages, in history and in snapshots", async () => {
  const older = [
    {
      id: "u",
      role: "user",
      content: [
        { type: "text", text: "This?" },
        { type: "binary", mimeType: "image/png", url: "https://x.test/a", id: "k" },
        { type: "binary", mimeType: "application/pdf", data: "QQ==", filename: "a.pdf" },
      ],
    },
    {
      id: "a",
      role: "assistant",
      content: "A leaf",
      thinking: { title: "Look", text: "Green.", startedAt: 1, endedAt: 2 },
    },
  ] as unknown as Message[];
  const current = [
    {
      id: "u",
      role: "user",
      content: [
        { type: "text", text: "This?" },
        {
          type: "image",
          source: { type: "url", value: "https://x.test/a", mimeType: "image/png" },
          metadata: { id: "k" },
        },
        {
          type: "document",
          source: { type: "data", value: "QQ==", mimeType: "application/pdf" },
          metadata: { filename: "a.pdf" },
        },
      ],
    },
    {
      id: "a-reasoning",
      role: "reasoning",
      content: "Green.",
      metadata: { title: "Look", startedAt: 1, endedAt: 2 },
    },
    { id: "a", role: "assistant", content: "A leaf" },
  ];
  expect(readMessages(older)).toEqual(current);
  expect(readMessages(current as Message[])).toEqual(current);
  const { agent } = await answerWith({ type: "MESSAGES_SNAPSHOT", messages: older });
  expect(agent.messages).toEqual(current);
});
