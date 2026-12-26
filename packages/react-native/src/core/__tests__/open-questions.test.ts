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
