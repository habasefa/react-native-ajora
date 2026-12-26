import { ProxiedAjoraRuntimeAgent, StatelessAjoraRuntimeAgent } from "../agent";
import { AjoraCore } from "../core";
import { streamingFetch } from "../../shared/streaming-fetch";

vi.mock("../../shared/streaming-fetch", () => ({
  streamingFetch: vi.fn((url: string, init: RequestInit) => fetch(url, init)),
}));

const encoder = new TextEncoder();
const STARTED = { type: "RUN_STARTED", threadId: "t", runId: "r" };
const FINISHED = { type: "RUN_FINISHED", threadId: "t", runId: "r" };

/** An SSE response the test feeds by hand; it fails when the request aborts. */
function openStream(signal?: AbortSignal | null) {
  let controller!: ReadableStreamDefaultController;
  const body = new ReadableStream({ start: (c) => void (controller = c) });
  signal?.addEventListener("abort", () =>
    controller.error(new DOMException("Aborted", "AbortError")),
  );
  return {
    response: new Response(body as any, {
      headers: { "content-type": "text/event-stream" },
    }),
    send: (...events: object[]) =>
      events.forEach((event) =>
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(event)}\n\n`)),
      ),
    comment: () => controller.enqueue(encoder.encode(": keep-alive\n\n")),
    close: () => controller.close(),
  };
}

describe("runtime agent streams", () => {
  const originalFetch = global.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let streams: ReturnType<typeof openStream>[];

  beforeEach(() => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.mocked(streamingFetch).mockClear();
    streams = [];
    fetchMock = vi.fn(async (url: string, init: RequestInit = {}) => {
      if (/\/stop\//.test(url)) return new Response("{}");
      if (init.signal?.aborted) throw new DOMException("Aborted", "AbortError");
      const stream = openStream(init.signal);
      streams.push(stream);
      return stream.response;
    });
    global.fetch = fetchMock as any;
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    global.fetch = originalFetch;
  });

  const createAgent = (transport: "rest" | "single" = "rest") =>
    new ProxiedAjoraRuntimeAgent({
      runtimeUrl: "https://runtime.example",
      agentId: "my agent",
      threadId: "t",
      headers: { Authorization: "Bearer x" },
      transport,
    });

  const finish = async (index = 0) => {
    await vi.waitFor(() => expect(streams.length).toBeGreaterThan(index));
    streams[index]!.send(STARTED, FINISHED);
    streams[index]!.close();
  };

  describe("connectAgent", () => {
    it("does not cut a stream that is still live after 15 s", async () => {
      vi.useFakeTimers();
      const agent = createAgent();
      const done = vi.fn();
      const connected = agent.connectAgent({}).then(done);
      await vi.advanceTimersByTimeAsync(5_000);
      streams[0]!.send(STARTED);
      await vi.advanceTimersByTimeAsync(300_000);
      expect(agent.isRunning).toBe(true);
      expect(done).not.toHaveBeenCalled();

      streams[0]!.send(FINISHED);
      streams[0]!.close();
      await vi.advanceTimersByTimeAsync(0);
      await connected;
      expect(done).toHaveBeenCalled();
    });

    it("gives up when no event arrives within 15 s", async () => {
      vi.useFakeTimers();
      const agent = createAgent();
      const result = expect(agent.connectAgent({})).rejects.toThrow(
        /15000ms/,
      );
      await vi.advanceTimersByTimeAsync(10_000);
      streams[0]!.comment();
      await vi.advanceTimersByTimeAsync(5_000);
      await result;
      expect(agent.isRunning).toBe(false);
      expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
    });

    it("leaves a run that replaced it alone when it times out", async () => {
      vi.useFakeTimers();
      const agent = createAgent();
      const connected = agent.connectAgent({}).catch(() => {});
      await vi.advanceTimersByTimeAsync(1_000);
      const run = agent.runAgent({});
      await vi.advanceTimersByTimeAsync(16_000);
      await connected;
      expect(fetchMock.mock.calls[1]![1].signal.aborted).toBe(false);
      streams[1]!.send(STARTED, FINISHED);
      streams[1]!.close();
      await vi.advanceTimersByTimeAsync(0);
      await run;
    });

    it("works after a stop", async () => {
      const agent = createAgent();
      await agent.abortRun();
      const connected = agent.connectAgent({});
      await finish();
      await expect(connected).resolves.toBeDefined();
    });

    it("works through the core after a stop, and stops again", async () => {
      const core = new AjoraCore({});
      const agent = createAgent();
      await core.stopAgent({ agent });
      const connected = core.connectAgent({ agent });
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      const { signal } = fetchMock.mock.calls.slice(-1)[0]![1];
      expect(signal.aborted).toBe(false);
      streams[0]!.send(STARTED);
      void core.stopAgent({ agent });
      expect(signal.aborted).toBe(true);
      await connected;
    });
  });

  describe("stopping and detaching", () => {
    const setup = () => {
      const agent = createAgent();
      const core = new AjoraCore({});
      const onError = vi.fn();
      core.subscribe({ onError });
      return { agent, core, onError };
    };
    /** A server that has not sent its headers yet. */
    const holdHeaders = () =>
      fetchMock.mockImplementation((url: string, init: RequestInit = {}) =>
        /\/stop\//.test(url)
          ? Promise.resolve(new Response("{}"))
          : new Promise((_resolve, reject) => {
              init.signal!.addEventListener("abort", () =>
                reject(new Error("FetchRequestCanceledException")),
              );
            }),
      );

    it("reports no error when stopped before the headers arrive", async () => {
      holdHeaders();
      const { agent, core, onError } = setup();
      const run = core.runAgent({ agent });
      await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
      await core.stopAgent({ agent });
      await run;
      expect(onError).not.toHaveBeenCalled();
    });

    it("reports no error when stopped while the answer streams", async () => {
      const { agent, core, onError } = setup();
      const run = core.runAgent({ agent });
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      streams[0]!.send(STARTED);
      await core.stopAgent({ agent });
      await run;
      expect(onError).not.toHaveBeenCalled();
    });

    it.each(["before the headers arrive", "while the answer streams"])(
      "closes the request when detached %s, without stopping the server",
      async (moment) => {
        if (moment.startsWith("before")) holdHeaders();
        const { agent, core, onError } = setup();
        const run = core.runAgent({ agent });
        await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled());
        streams[0]?.send(STARTED);
        const { signal } = fetchMock.mock.calls[0]![1];
        expect(signal.aborted).toBe(false);
        await agent.detachActiveRun();
        await run;
        expect(signal.aborted).toBe(true);
        expect(fetchMock).toHaveBeenCalledTimes(1);
        expect(onError).not.toHaveBeenCalled();
      },
    );
  });

  describe("failures", () => {
    const setup = () => {
      const core = new AjoraCore({});
      const agent = createAgent();
      core.addAgent__unsafe_dev_only({ id: "my agent", agent });
      const onError = vi.fn();
      core.subscribe({ onError });
      return { agent, core, onError };
    };

    /** Like a server that neither sends a run again nor has a history. */
    const cannotResume = () =>
      fetchMock.mockImplementation(
        async () => new Response("{}", { status: 404 }),
      );

    it("does not take a stream that ends before the run for a complete answer", async () => {
      const { agent, core, onError } = setup();
      const run = core.runAgent({ agent }).catch((e) => e);
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      streams[0]!.send(
        STARTED,
        { type: "TEXT_MESSAGE_START", messageId: "m", role: "assistant" },
        { type: "TEXT_MESSAGE_CONTENT", messageId: "m", delta: "Half an" },
      );
      await vi.waitFor(() =>
        expect(agent.messages[0]).toMatchObject({ content: "Half an" }),
      );
      cannotResume();
      streams[0]!.close();
      expect(await run).toMatchObject({
        kind: "interrupted",
        isRetryable: true,
      });
      expect(agent.messages[0]).toMatchObject({ content: "Half an" });
      expect(onError).toHaveBeenCalledTimes(1);
    });

    it("answers a tool call that was cut off, so that the history stays valid", async () => {
      const { agent, core } = setup();
      const run = core.runAgent({ agent }).catch((e) => e);
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      streams[0]!.send(
        STARTED,
        { type: "TOOL_CALL_START", toolCallId: "c", toolCallName: "search" },
        { type: "TOOL_CALL_ARGS", toolCallId: "c", delta: '{"q":' },
      );
      await vi.waitFor(() => expect(agent.messages).toHaveLength(1));
      cannotResume();
      streams[0]!.close();
      await run;
      expect(agent.messages[1]).toMatchObject({
        role: "tool",
        toolCallId: "c",
      });
    });

    it("reports an answer without any event", async () => {
      const { agent, core } = setup();
      const run = core.runAgent({ agent }).catch((e) => e);
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      streams[0]!.close();
      expect(await run).toMatchObject({ kind: "protocol" });
    });

    it("accepts a connect stream without events: the thread has no live run", async () => {
      const { agent, core, onError } = setup();
      const connect = core.connectAgent({ agent });
      await vi.waitFor(() => expect(streams).toHaveLength(1));
      streams[0]!.close();
      await connect;
      expect(onError).not.toHaveBeenCalled();
    });

    it("reports a refused request once, with its kind", async () => {
      fetchMock.mockResolvedValue(
        new Response(JSON.stringify({ message: "Slow down" }), {
          status: 429,
          headers: { "content-type": "application/json" },
        }),
      );
      const { agent, core, onError } = setup();
      const error = await core.runAgent({ agent }).catch((e) => e);
      expect(error).toMatchObject({ kind: "rate_limit", status: 429 });
      expect(onError).toHaveBeenCalledTimes(1);
      expect(onError.mock.calls[0]![0]).toMatchObject({
        code: "agent_run_failed",
        error,
      });
    });
  });

  it.each([
    ["rest", "run", "https://runtime.example/agent/my%20agent/run"],
    ["rest", "connect", "https://runtime.example/agent/my%20agent/connect"],
    ["single", "run", "https://runtime.example"],
    ["single", "connect", "https://runtime.example"],
  ] as const)(
    "sends %s %s requests through the React Native streaming path",
    async (transport, kind, url) => {
      const agent = createAgent(transport);
      const result =
        kind === "run" ? agent.runAgent({}) : agent.connectAgent({});
      await finish();
      await result;
      expect(streamingFetch).toHaveBeenCalledTimes(1);
      expect(vi.mocked(streamingFetch).mock.calls[0]![0]).toBe(url);
    },
  );

  it("keeps the REST run request as it was", async () => {
    const agent = createAgent();
    const run = agent.runAgent({ runId: "r", forwardedProps: { a: 1 } });
    await finish();
    await run;
    const [, init] = fetchMock.mock.calls[0]!;
    expect(init.method).toBe("POST");
    expect(init.headers).toEqual({
      Authorization: "Bearer x",
      "Content-Type": "application/json",
      Accept: "text/event-stream",
    });
    expect(JSON.parse(init.body)).toEqual({
      protocolVersion: "1.0",
      threadId: "t",
      runId: "r",
      tools: [],
      context: [],
      forwardedProps: { a: 1 },
      state: {},
      messages: [],
    });
  });

  it("sends stateless REST runs through the React Native streaming path", async () => {
    const agent = new StatelessAjoraRuntimeAgent({
      url: "https://runtime.example/s",
    });
    const run = agent.runAgent({});
    await finish();
    await run;
    expect(streamingFetch).toHaveBeenCalledTimes(1);
  });
});
