import type { Message } from "../../ag-ui";
import { ProxiedAjoraRuntimeAgent } from "../agent";
import { AjoraCore } from "../core";

const answer = (events: object[]) =>
  new Response(
    events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );
const START = { type: "RUN_STARTED", threadId: "t", runId: "r" };
const END = { type: "RUN_FINISHED", threadId: "t", runId: "r" };

let fetchMock: ReturnType<typeof vi.fn>;
let core: AjoraCore;
let agent: ProxiedAjoraRuntimeAgent;

beforeEach(() => {
  fetchMock = vi.fn(async () => answer([START, END]));
  vi.stubGlobal("fetch", fetchMock);
  core = new AjoraCore({});
  agent = new ProxiedAjoraRuntimeAgent({
    runtimeUrl: "https://runtime.example",
    agentId: "a",
    threadId: "t",
  });
  core.addAgent__unsafe_dev_only({ id: "a", agent });
});
afterEach(() => vi.unstubAllGlobals());

it("lets the user go on without answering a question of the agent", async () => {
  const interrupts = [{ id: "i", reason: "approval" }];
  const outcome = { type: "interrupt", interrupts };
  fetchMock.mockResolvedValueOnce(answer([START, { ...END, outcome }]));
  await core.runAgent({ agent });
  expect(agent.pendingInterrupts).toMatchObject(interrupts);

  agent.addMessage({ id: "q", role: "user", content: "Never mind" });
  await core.runAgent({ agent });

  expect(agent.pendingInterrupts).toEqual([]);
  expect(JSON.parse(fetchMock.mock.calls[1]![1].body)).not.toHaveProperty(
    "resume",
  );
});

it("does not show reasoning twice when history names it differently", async () => {
  const thought = (id: string): Message => ({
    id,
    role: "reasoning",
    content: "Hm.",
  });
  const said: Message = { id: "m", role: "assistant", content: "Yes" };
  const unsaved: Message = { id: "q2", role: "user", content: "And?" };
  agent.setMessages([thought("live"), said, unsaved]);
  fetchMock.mockResolvedValueOnce(
    Response.json({
      messages: [thought("stored"), said],
      hasMore: false,
      oldestMessageId: "stored",
    }),
  );
  await core.loadHistory({ agent, threadId: "t" });
  expect(agent.messages.map(({ id }) => id)).toEqual(["stored", "m", "q2"]);
});

it("still knows what the agent waits for after a fresh start", async () => {
  const interrupts = [{ id: "i", reason: "approval" }];
  const messages = [{ id: "m", role: "assistant", content: "May I?" }];
  fetchMock.mockResolvedValueOnce(
    Response.json({ messages, hasMore: false, interrupts }),
  );
  await core.loadHistory({ agent, threadId: "t" });
  expect(agent.pendingInterrupts).toEqual(interrupts);
});

describe("a thread that was left with an unanswered tool call", () => {
  const history = (...names: string[]) =>
    Response.json({
      messages: [
        { id: "q", role: "user", content: "Pay" },
        {
          id: "m",
          role: "assistant",
          content: "",
          toolCalls: names.map((name) => ({
            id: `call-${name}`,
            type: "function",
            function: { name, arguments: "{}" },
          })),
        },
      ],
      hasMore: false,
    });

  it("does not run the tool again when the thread is opened", async () => {
    const pay = vi.fn(async () => "paid");
    core.addTool({ name: "pay", handler: pay });
    fetchMock.mockImplementation(async (url: string) => {
      if (url.endsWith("/history")) return history("pay");
      // The history arrives while the chat asks for a live answer.
      await new Promise((resolve) => setTimeout(resolve, 20));
      return answer([]);
    });
    await Promise.all([
      core.connectAgent({ agent }),
      core.loadHistory({ agent, threadId: "t" }),
    ]);
    expect(agent.messages).toHaveLength(2);
    expect(pay).not.toHaveBeenCalled();
    expect(core.resumeToolCalls({ agent })).toBeUndefined();
  });

  it("asks once more if the tool only waits for the user", async () => {
    const approve = vi.fn(async () => "yes");
    core.addTool({ name: "approve", handler: approve, waitsForUser: true });
    fetchMock.mockResolvedValueOnce(history("approve"));
    await core.loadHistory({ agent, threadId: "t" });
    const resumed = core.resumeToolCalls({ agent, modelId: "m1" });
    expect(core.resumeToolCalls({ agent })).toBeUndefined();
    await resumed;
    expect(approve).toHaveBeenCalledTimes(1);
    const body = JSON.parse(fetchMock.mock.calls[1]![1].body);
    expect(body.forwardedProps.model).toBe("m1");
    expect(body.messages.at(-1)).toMatchObject({
      role: "tool",
      toolCallId: "call-approve",
      content: "yes",
    });
  });
});

describe("hasMessage", () => {
  const params = () => ({ agent, threadId: "other", messageId: "q" });

  it("asks the server without touching what the chat shows", async () => {
    fetchMock.mockImplementation(async () =>
      Response.json({
        messages: [{ id: "q", role: "user", content: "Hi" }],
        hasMore: false,
      }),
    );
    expect(await core.hasMessage(params())).toBe(true);
    expect(await core.hasMessage({ ...params(), messageId: "x" })).toBe(false);
    expect(agent.messages).toEqual([]);
  });

  it("knows that a thread that does not exist has none", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 404 }));
    expect(await core.hasMessage(params())).toBe(false);
  });

  it("does not guess when the server refuses to say", async () => {
    fetchMock.mockResolvedValueOnce(Response.json({}, { status: 403 }));
    await expect(core.hasMessage(params())).rejects.toThrow();
  });
});
