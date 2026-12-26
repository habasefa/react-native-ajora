import { ProxiedAjoraRuntimeAgent } from "../agent";
import { AjoraCore } from "../core";

const encoder = new TextEncoder();
const STARTED = { type: "RUN_STARTED", threadId: "t" };
const TEXT_START = {
  type: "TEXT_MESSAGE_START",
  messageId: "m",
  role: "assistant",
};
const text = (delta: string) => ({
  type: "TEXT_MESSAGE_CONTENT",
  messageId: "m",
  delta,
});
const TEXT_END = { type: "TEXT_MESSAGE_END", messageId: "m" };
const FINISHED = { type: "RUN_FINISHED", threadId: "t" };

interface Stream {
  url: string;
  runId: string;
  headers: Record<string, string>;
  send: (...events: object[]) => void;
  heartbeat: () => void;
  close: () => void;
  cut: () => void;
}

let streams: Stream[];
/** Answers a request instead of opening a stream. */
let answer: (url: string) => Response | undefined;
let core: AjoraCore;
let agent: ProxiedAjoraRuntimeAgent;
let onError: ReturnType<typeof vi.fn<() => void>>;

beforeEach(() => {
  vi.useFakeTimers();
  streams = [];
  answer = () => undefined;
  vi.stubGlobal("fetch", async (url: string, init: RequestInit) => {
    const response = answer(url);
    if (response) return response;
    const { runId } = JSON.parse(init.body as string);
    const body = new ReadableStream({
      start(controller) {
        const write = (chunk: string) =>
          controller.enqueue(encoder.encode(chunk));
        streams.push({
          url,
          runId,
          headers: Object.fromEntries(new Headers(init.headers).entries()),
          send: (...events) =>
            events.forEach((event) =>
              write(`data: ${JSON.stringify(event)}\n\n`),
            ),
          heartbeat: () => write(": heartbeat\n\n"),
          close: () => controller.close(),
          cut: () => controller.error(new TypeError("Network request failed")),
        });
      },
    });
    return new Response(body as never, {
      headers: { "content-type": "text/event-stream" },
    });
  });
  core = new AjoraCore({});
  agent = new ProxiedAjoraRuntimeAgent({
    runtimeUrl: "https://runtime.example",
    agentId: "a",
    threadId: "t",
  });
  core.addAgent__unsafe_dev_only({ id: "a", agent });
  onError = vi.fn<() => void>();
  core.subscribe({ onError });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const pass = (ms: number) => vi.advanceTimersByTimeAsync(ms);

/** Asks, and receives the beginning of the answer. */
async function start(forwardedProps: Record<string, unknown> = {}) {
  core.setProperties(forwardedProps);
  const run: { result?: unknown; isOver: boolean } = { isOver: false };
  void core
    .runAgent({ agent })
    .catch((error) => error)
    .then((result) => Object.assign(run, { result, isOver: true }));
  await pass(0);
  streams[0]!.send({ ...STARTED, runId: streams[0]!.runId }, TEXT_START, text("One "));
  await pass(100);
  return run;
}
const shownText = () => agent.messages.map(({ content }) => content);

it("does not wait for heartbeats after the app was in the background", async () => {
  await start();
  streams[0]!.heartbeat();
  await pass(100);
  // Alive: something arrives in time.
  await core.retryRuntimeConnection();
  await pass(1_000);
  streams[0]!.send(text("two"));
  await pass(5_000);
  expect(streams).toHaveLength(1);

  await core.retryRuntimeConnection();
  await pass(1_900);
  expect(streams).toHaveLength(1);
  await pass(1_500);
  expect(streams).toHaveLength(2);
  const again = { runId: streams[0]!.runId };
  streams[1]!.send(
    { ...STARTED, ...again },
    TEXT_START,
    text("One two three"),
    TEXT_END,
    { ...FINISHED, ...again },
  );
  streams[1]!.close();
  await pass(100);
  expect(shownText()).toEqual(["One two three"]);
});

it("leaves a silent server without heartbeats alone", async () => {
  await start();
  await core.retryRuntimeConnection();
  await pass(60_000);
  expect(streams).toHaveLength(1);
});

it("notices a dead connection by the missing heartbeats", async () => {
  const run = await start();
  streams[0]!.heartbeat();
  await pass(30_000);
  streams[0]!.heartbeat();
  await pass(39_000);
  expect(streams).toHaveLength(1);
  await pass(2_000);
  expect(streams).toHaveLength(2);

  const [first, second] = streams as [Stream, Stream];
  expect(second.url).toContain("/connect");
  const again = { runId: first.runId };
  second.send(
    { ...STARTED, ...again },
    TEXT_START,
    text("One two"),
    TEXT_END,
    { ...FINISHED, ...again },
  );
  second.close();
  await pass(100);
  expect(run.isOver).toBe(true);
  expect(shownText()).toEqual(["One two"]);
  expect(onError).not.toHaveBeenCalled();
});

it("leaves a silent server without heartbeats alone", async () => {
  await start();
  await pass(10 * 60_000);
  expect(streams).toHaveLength(1);
  expect(agent.isReconnecting).toBe(false);
});

it("gives up after a while, and says that the answer was interrupted", async () => {
  const run = await start();
  let attempts = 0;
  answer = () => {
    attempts += 1;
    throw new TypeError("Network request failed");
  };
  streams[0]!.cut();
  await pass(60_000);
  expect(agent.isReconnecting).toBe(true);
  expect(run.isOver).toBe(false);
  await pass(60_000);
  expect(run.result).toMatchObject({ kind: "interrupted" });
  expect(attempts).toBe(20);
  expect(agent.isReconnecting).toBe(false);
  expect(onError).toHaveBeenCalledTimes(1);
  expect(shownText()).toEqual(["One "]);
});

it("tries again at once when the app is back, with the current sign-in", async () => {
  await start();
  answer = () => new Response("{}", { status: 503 });
  streams[0]!.cut();
  await pass(20_000);
  answer = () => undefined;
  agent.headers = { Authorization: "new" };
  await core.retryRuntimeConnection();
  await pass(0);
  expect(streams).toHaveLength(2);
  expect(streams[1]!.headers).toMatchObject({ authorization: "new" });
});

it("does not go on with other events than before", async () => {
  const run = await start();
  streams[0]!.cut();
  await pass(1_000);
  streams[1]!.send({ ...STARTED, runId: streams[0]!.runId }, TEXT_START, {
    ...text("Else"),
    messageId: "other",
  });
  await pass(100);
  expect(run.result).toMatchObject({ kind: "interrupted" });
  expect(shownText()).toEqual(["One "]);
});

it("does not take a later answer for the one that broke", async () => {
  const run = await start();
  const history = { messages: [], hasMore: false };
  streams[0]!.cut();
  await pass(1_000);
  answer = () => Response.json(history);
  streams[1]!.send({ ...STARTED, runId: "later" }, TEXT_START, text("Other"));
  await pass(1_000);
  expect(run.result).toMatchObject({ kind: "interrupted" });
  expect(shownText()).toEqual(["One "]);
});

it("keeps the agent's question that was asked meanwhile", async () => {
  await start();
  const interrupts = [{ id: "i", reason: "approval" }];
  answer = (url) =>
    url.endsWith("/history")
      ? Response.json({
          messages: [{ id: "m", role: "assistant", content: "One two?" }],
          hasMore: false,
          interrupts,
        })
      : undefined;
  streams[0]!.cut();
  await pass(1_000);
  streams[1]!.send(
    { ...STARTED, runId: "connect-1" },
    { ...FINISHED, runId: "connect-1" },
  );
  await pass(1_000);
  expect(shownText()).toEqual(["One two?"]);
  expect(agent.pendingInterrupts).toEqual(interrupts);
  expect(onError).not.toHaveBeenCalled();
});

it.each([{ isEphemeral: true }, { stateless: true }])(
  "does not join a run again that ended with its connection: %o",
  async (forwardedProps) => {
    const run = await start(forwardedProps);
    streams[0]!.cut();
    await pass(10_000);
    expect(run.result).toMatchObject({ kind: "interrupted" });
    expect(streams).toHaveLength(1);
  },
);

describe("a stop while the connection is broken", () => {
  let stops: string[];
  const stopOffline = async () => {
    await start();
    stops = [];
    answer = (url) => {
      if (url.includes("/stop/")) stops.push(url);
      throw new TypeError("Network request failed");
    };
    streams[0]!.cut();
    await pass(1_000);
    core.stopAgent({ agent });
    await pass(3_000);
    expect(agent.isRunning).toBe(false);
    answer = (url) => {
      if (!url.includes("/stop/")) return undefined;
      stops.push(url);
      return Response.json({ stopped: true });
    };
    stops = [];
  };

  it("reaches the server once the connection is back", async () => {
    await stopOffline();
    await pass(20_000);
    expect(stops).toHaveLength(1);
    expect(onError).not.toHaveBeenCalled();
  });

  it("does not stop the next answer instead", async () => {
    await stopOffline();
    void core.runAgent({ agent }).catch(() => {});
    await pass(20_000);
    expect(streams).toHaveLength(2);
    expect(stops).toEqual([]);
  });
});
