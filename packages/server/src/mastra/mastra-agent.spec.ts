import { describe, expect, it, vi } from "vitest";
import { EventType, type BaseEvent, type Message } from "@ag-ui/client";
import type { RequestContext } from "@mastra/core/request-context";
import type { ModelMessage } from "./model-messages";
import { lastValueFrom, toArray } from "rxjs";
import { MastraAgent, type MastraAgentConfig } from "./mastra-agent";

type Part = { type: string; payload: Record<string, unknown> };
type StreamOptions = {
  requestContext: RequestContext;
  maxSteps: number;
  modelSettings?: unknown;
  abortSignal?: AbortSignal;
  activeTools?: string[];
  prepareStep: (args: { stepNumber: number }) => unknown;
};

const text = (value: string): Part => ({
  type: "text-delta",
  payload: { text: value },
});
const tool = (toolCallId: string): Part[] => [
  {
    type: "tool-call",
    payload: { toolCallId, toolName: "search", args: { q: "motion" } },
  },
  { type: "tool-result", payload: { toolCallId, result: { ok: true } } },
];
const finish: Part = { type: "finish", payload: {} };

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1kAAAAASUVORK5CYII=",
  "base64",
);
const photoUrl = "https://images.example.com/users/7/photo.png";
const photo = {
  type: "image" as const,
  source: { type: "url" as const, value: photoUrl, mimeType: "image/png" },
};
const images = {
  isStorageUrl: (url: URL) => url.hostname === "images.example.com",
};

function local(parts: Part[], config: Partial<MastraAgentConfig> = {}) {
  const stream = vi.fn((_messages: ModelMessage[], _options: StreamOptions) =>
    Promise.resolve({
      fullStream: (async function* () {
        await Promise.resolve();
        yield* parts;
      })(),
    }),
  );
  const agent = new MastraAgent({
    agent: { getMemory: () => Promise.resolve(undefined), stream },
    resourceId: "user-7",
    ...config,
  } as unknown as MastraAgentConfig);
  return { agent, stream };
}

const run = (
  agent: MastraAgent,
  messages: Message[] = [{ id: "u1", role: "user", content: "Explain motion" }],
  tools: Array<{ name: string; description: string; parameters: object }> = [],
) =>
  lastValueFrom(
    agent
      .run({ threadId: "t", runId: "r", messages, tools, context: [] })
      .pipe(toArray()),
  );

const bind = (
  agent: MastraAgent,
  values: Record<string, unknown> = {},
  controller = new AbortController(),
  clientToolsOnly = false,
) => {
  agent.bindRun({
    signal: controller.signal,
    clientToolsOnly,
    context: new Map(Object.entries(values)),
  });
  return controller;
};

const fields = (events: BaseEvent[], type: EventType, field: string) =>
  events
    .filter((event) => event.type === type)
    .map((event) => (event as unknown as Record<string, unknown>)[field]);

describe("messages", () => {
  it("sends exactly the conversation, with images as bytes", async () => {
    const fetchBefore = global.fetch;
    global.fetch = vi.fn().mockResolvedValue(new Response(PNG));
    try {
      const { agent, stream } = local([text("A dot."), finish], { images });
      const messages: Message[] = [
        { id: "s", role: "system", content: "Earlier: motion." },
        {
          id: "u",
          role: "user",
          content: [{ type: "text", text: "What is this?" }, photo],
        },
      ];
      const original = structuredClone(messages);
      await run(agent, messages);
      expect(stream.mock.calls[0][0]).toEqual([
        { role: "system", content: "Earlier: motion." },
        {
          role: "user",
          content: [
            { type: "text", text: "What is this?" },
            { type: "image", image: PNG, mediaType: "image/png" },
          ],
        },
      ]);
      expect(messages).toEqual(original);
    } finally {
      global.fetch = fetchBefore;
    }
  });

  it("downloads nothing without an image policy", async () => {
    const { agent, stream } = local([]);
    const content = [photo];
    await expect(
      run(agent, [{ id: "u", role: "user", content }]),
    ).rejects.toThrow("Image access");
    expect(stream).not.toHaveBeenCalled();
  });

  it("survives tool arguments that are not valid JSON", async () => {
    const { agent, stream } = local([text("Ok"), finish]);
    await run(agent, [
      {
        id: "a",
        role: "assistant",
        toolCalls: [
          {
            id: "c",
            type: "function",
            function: { name: "search", arguments: '{"q": "mo' },
          },
        ],
      },
      { id: "t", role: "tool", toolCallId: "c", content: "none" },
      { id: "u", role: "user", content: "Go on" },
    ]);
    const sent = JSON.stringify(stream.mock.calls[0][0]);
    expect(sent).toContain("invalidArguments");
    expect(sent.match(/"toolName":"search"/g)).toHaveLength(2);
  });
});

describe("events", () => {
  it("starts a new message for text after a tool call", async () => {
    const { agent } = local([
      text("Let me "),
      text("look."),
      ...tool("c1"),
      text("Found "),
      text("it."),
      finish,
    ]);
    const events = await run(agent);
    const ids = fields(events, EventType.TEXT_MESSAGE_CONTENT, "messageId");
    expect(ids).toHaveLength(4);
    expect(ids[0]).toBe(ids[1]);
    expect(ids[2]).toBe(ids[3]);
    expect(ids[0]).not.toBe(ids[2]);
    expect(
      fields(events, EventType.TOOL_CALL_START, "parentMessageId"),
    ).toEqual([ids[0]]);
  });

  it("answers for a tool that threw, without the cause", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    const [call] = tool("c1");
    const error = new Error("db.internal refused");
    const { agent } = local([
      call,
      { type: "tool-error", payload: { toolCallId: "c1", error } },
      text("Sorry."),
      finish,
    ]);
    const events = await run(agent);
    log.mockRestore();
    expect(fields(events, EventType.TOOL_CALL_RESULT, "content")).toEqual([
      '{"error":"The tool failed."}',
    ]);
  });

  it("sends reasoning only when asked to", async () => {
    const parts: Part[] = [
      { type: "reasoning-delta", payload: { text: "Hm" } },
      { type: "reasoning-delta", payload: { text: "m." } },
      text("Yes."),
      finish,
    ];
    const types = async (config: Partial<MastraAgentConfig>) =>
      (await run(local(parts, config).agent)).map(({ type }) => type);
    const answer = [
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ];
    expect(await types({})).toEqual([EventType.RUN_STARTED, ...answer]);
    expect(await types({ sendReasoning: true })).toEqual([
      EventType.RUN_STARTED,
      EventType.REASONING_START,
      EventType.REASONING_MESSAGE_START,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_CONTENT,
      EventType.REASONING_MESSAGE_END,
      EventType.REASONING_END,
      ...answer,
    ]);
  });

  it("adds no text of its own when the model writes none", async () => {
    const { agent } = local([...tool("c1"), finish]);
    const events = await run(agent);
    expect(fields(events, EventType.TEXT_MESSAGE_CONTENT, "delta")).toEqual([]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it.each([
    [new Error("overloaded")],
    ["overloaded"],
    [{ message: "overloaded" }],
  ])("fails with a real error for %p", async (error) => {
    const { agent } = local([{ type: "error", payload: { error } }]);
    const failure = await run(agent).catch((reason: unknown) => reason);
    expect(failure).toBeInstanceOf(Error);
    expect((failure as Error).message).toBe("overloaded");
  });
});

describe("limits", () => {
  it("can pick its limits for each run, and passes model settings on", async () => {
    const { agent, stream } = local([finish], {
      maxSteps: ({ requestContext }) =>
        requestContext.get("short") ? 2 : undefined,
      modelSettings: { maxOutputTokens: 9 },
    });
    const short = agent.clone();
    short.bindRun({
      signal: new AbortController().signal,
      clientToolsOnly: false,
      context: new Map([["short", true]]),
    });
    await run(short);
    await run(agent.clone());
    expect(
      stream.mock.calls.map(([, options]) => [
        options.maxSteps,
        options.modelSettings,
      ]),
    ).toEqual([
      [2, { maxOutputTokens: 9 }],
      [8, { maxOutputTokens: 9 }],
    ]);
  });

  it("keeps the type of a subclass when cloned", () => {
    class Special extends MastraAgent {}
    const agent = new Special({ agent: {} as never, resourceId: "x" });
    expect(agent.clone().clone()).toBeInstanceOf(Special);
  });

  it("uses its options, and keeps the last step for the answer", async () => {
    const { agent, stream } = local([finish], { maxSteps: 5, maxToolSteps: 3 });
    await run(agent);
    const { maxSteps, prepareStep } = stream.mock.calls[0][1];
    expect(maxSteps).toBe(5);
    expect(prepareStep({ stepNumber: 2 })).toBeUndefined();
    expect(prepareStep({ stepNumber: 3 })).toMatchObject({
      toolChoice: "none",
    });
  });

  it("applies to remote agents too, and reports their errors", async () => {
    const stream = vi.fn((_options: StreamOptions) =>
      Promise.resolve({
        processDataStream: ({
          onChunk,
        }: {
          onChunk: (part: Part) => Promise<void>;
        }) =>
          onChunk({ type: "error", payload: { error: "remote down" } }).catch(
            () => {},
          ),
      }),
    );
    const agent = new MastraAgent({
      agent: { stream },
      maxSteps: 4,
    } as unknown as MastraAgentConfig);
    await expect(run(agent)).rejects.toThrow("remote down");
    expect(stream.mock.calls[0][0].maxSteps).toBe(4);
  });
});

describe("a bound run", () => {
  it("keeps the context of one user out of the run of another", async () => {
    const { agent, stream } = local([finish]);
    const [ada, bob] = [agent.clone(), agent.clone().clone()];
    bind(ada, { user: "ada", secret: 1 });
    bind(bob, { user: "bob" });
    await Promise.all([run(ada), run(bob)]);
    const [first, second] = stream.mock.calls.map(
      ([, options]) => options.requestContext,
    );
    expect(first.get("user")).toBe("ada");
    expect(second.get("user")).toBe("bob");
    expect(second.has("secret")).toBe(false);
    expect(agent.requestContext.has("user")).toBe(false);
  });

  it("ends quietly when it is stopped", async () => {
    const controller = new AbortController();
    const parts: Part[] = [text("One"), text("Two"), finish];
    const { agent } = local(parts);
    bind(agent, {}, controller);
    Object.defineProperty(parts[0].payload, "text", {
      get: () => {
        controller.abort();
        return "One";
      },
    });
    const events = await run(agent);
    expect(fields(events, EventType.TEXT_MESSAGE_CONTENT, "delta")).toEqual([
      "One",
    ]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("can be limited to the tools of the app", async () => {
    const { agent, stream } = local([finish]);
    bind(agent, {}, undefined, true);
    await run(agent, undefined, [
      { name: "suggest", description: "", parameters: {} },
    ]);
    expect(stream.mock.calls[0][1].activeTools).toEqual(["suggest"]);
  });
});
