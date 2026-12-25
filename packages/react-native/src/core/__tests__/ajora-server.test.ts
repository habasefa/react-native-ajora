// The app's client against the real server, with only the network left out.
import { HttpAgent, type BaseEvent } from "@ag-ui/client";
import { AjoraRuntime, createAjoraHandler } from "@ajora/server";
import { Observable } from "rxjs";
import { AjoraCore, AjoraCoreRuntimeConnectionStatus } from "../core";

const runtimeUrl = "https://app.test/api/ajora";

class HelloAgent extends HttpAgent {
  constructor() {
    super({ url: "https://unused.test" });
  }
  run({ threadId, runId }: { threadId: string; runId: string }) {
    const messageId = `answer-${runId}`;
    return new Observable<BaseEvent>((subscriber) => {
      const events = [
        { type: "RUN_STARTED", threadId, runId },
        { type: "TEXT_MESSAGE_START", messageId, role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId, delta: "Hello" },
        { type: "TEXT_MESSAGE_END", messageId },
        { type: "RUN_FINISHED", threadId, runId },
      ];
      for (const event of events) subscriber.next(event as BaseEvent);
      subscriber.complete();
    });
  }
}

describe.each(["rest", "single"] as const)("@ajora/server, %s", (transport) => {
  let core: AjoraCore;

  beforeEach(async () => {
    const handler = createAjoraHandler(
      new AjoraRuntime({
        authenticate: (request) => {
          const id = request.headers.get("authorization");
          return id ? { id } : null;
        },
        agents: { default: new HelloAgent() as never },
      }),
      { basePath: "/api/ajora" },
    );
    vi.stubGlobal("fetch", (input: RequestInfo | URL, init?: RequestInit) =>
      handler(new Request(input, init)),
    );
    vi.stubGlobal("window", {});
    core = new AjoraCore({
      runtimeUrl,
      runtimeTransport: transport,
      headers: { Authorization: "sara" },
    });
    await vi.waitFor(() =>
      expect(core.runtimeConnectionStatus).toBe(
        AjoraCoreRuntimeConnectionStatus.Connected,
      ),
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("answers, then has the chat in its history and list", async () => {
    const agent = core.getAgent("default")!;
    agent.threadId = "chat-1";
    agent.addMessage({ id: "question", role: "user", content: "Hi" });
    await core.runAgent({ agent });
    expect(agent.messages.at(-1)).toMatchObject({
      role: "assistant",
      content: "Hello",
    });

    const list = await core.listThreads("default", { resourceId: "sara" });
    expect(list.threads.map((thread) => thread.id)).toEqual(["chat-1"]);

    const history = await core.loadHistory({ agent, threadId: "chat-1", limit: 10 });
    expect(history.messages.map((message) => message.content)).toEqual([
      "Hi",
      "Hello",
    ]);
  });

  it("creates a chat", async () => {
    const thread = await core.createThread("default", { title: "Physics" });
    expect(thread.title).toBe("Physics");
    const { threads } = await core.listThreads("default", { resourceId: "sara" });
    expect(threads).toMatchObject([{ id: thread.id, title: "Physics" }]);
  });
});
