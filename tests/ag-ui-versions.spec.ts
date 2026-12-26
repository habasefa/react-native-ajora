import * as since from "@ag-ui/client";
import { PostgresAgentRunner } from "@ajora/postgres";
import {
  AjoraRuntime,
  createAjoraHandler,
  InMemoryAgentRunner,
  toExpress,
  type AgentRunner,
  type ImagePolicy,
} from "@ajora/server";
import * as before from "ag-ui-client-0";
import express from "express";
import type { Server } from "node:http";
import type { AddressInfo } from "node:net";
import { from, Observable } from "rxjs";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vitest";
import {
  asking,
  say,
  ScriptedAgent,
  talkUntilStopped,
  until,
} from "./scripted-agent";
import { createTestSchema } from "./test-schema";

// The published clients of both generations, talking to a real server.

const PHOTO = "https://files.example.com/7/leaf.png";
const oldPhoto = { type: "binary", mimeType: "image/png", url: PHOTO };
const newPhoto = {
  type: "image",
  source: { type: "url", value: PHOTO, mimeType: "image/png" },
};
const images: ImagePolicy = {
  isOwnImage: (url, userId) => url.pathname.startsWith(`/${userId}/`),
  isStorageUrl: () => true,
};

type Script = ConstructorParameters<typeof ScriptedAgent>[0];
type Loose = Record<string, unknown>;

/** What agents built with AG-UI 1.x do, in this process. */
class ModernAgent extends since.AbstractAgent {
  static seen: Loose[] = [];
  /** Keep the answer open until it is stopped. */
  static hold = false;
  private finish = () => {};
  constructor(private readonly events: Loose[]) {
    super();
  }
  override clone() {
    return new ModernAgent(this.events) as this;
  }
  override abortRun() {
    this.finish();
  }
  run(input: since.RunAgentInput): Observable<since.BaseEvent> {
    ModernAgent.seen.push(input as unknown as Loose);
    const { threadId, runId } = input;
    return new Observable((subscriber) => {
      const send = (event: Loose) =>
        subscriber.next(event as unknown as since.BaseEvent);
      send({ type: "RUN_STARTED", threadId, runId });
      this.events.forEach(send);
      this.finish = () => {
        send({ type: "RUN_FINISHED", threadId, runId });
        subscriber.complete();
      };
      if (!ModernAgent.hold) this.finish();
    });
  }
}

class OldClient extends before.HttpAgent {
  override connect(input: before.RunAgentInput) {
    const url = this.url.replace("/run", "/connect");
    return new before.HttpAgent({ url, headers: this.headers }).run(input);
  }
}
class NewClient extends since.HttpAgent {
  override connect(input: since.RunAgentInput) {
    const url = this.url.replace("/run", "/connect");
    return new since.HttpAgent({ url, headers: this.headers }).run(input);
  }
}

/** An agent whose package brings its own, older AG-UI. */
class OlderAgent extends before.AbstractAgent {
  override clone() {
    return new OlderAgent();
  }
  run({ threadId, runId }: before.RunAgentInput) {
    const messageId = `a-${runId}`;
    const { EventType: type } = before;
    return from([
      { type: type.RUN_STARTED, threadId, runId },
      { type: type.THINKING_START },
      { type: type.THINKING_TEXT_MESSAGE_START },
      { type: type.THINKING_TEXT_MESSAGE_CONTENT, delta: "Hm" },
      { type: type.THINKING_TEXT_MESSAGE_END },
      { type: type.THINKING_END },
      { type: type.TEXT_MESSAGE_START, messageId, role: "assistant" },
      { type: type.TEXT_MESSAGE_CONTENT, messageId, delta: "A leaf." },
      { type: type.TEXT_MESSAGE_END, messageId },
      { type: type.RUN_FINISHED, threadId, runId },
    ] as before.BaseEvent[]);
  }
}

const reasoning = (id: string, ...deltas: string[]): Loose[] => [
  { type: "REASONING_START", messageId: `${id}-span` },
  { type: "REASONING_MESSAGE_START", messageId: id, role: "reasoning" },
  ...deltas.map((delta) => ({
    type: "REASONING_MESSAGE_CONTENT",
    messageId: id,
    delta,
  })),
  { type: "REASONING_MESSAGE_END", messageId: id },
  { type: "REASONING_END", messageId: `${id}-span` },
];
const answer = (id: string, text: string): Loose[] => [
  { type: "TEXT_MESSAGE_START", messageId: id, role: "assistant" },
  { type: "TEXT_MESSAGE_CONTENT", messageId: id, delta: text },
  { type: "TEXT_MESSAGE_END", messageId: id },
];

describe.each<[string, () => Promise<[AgentRunner, () => Promise<void>]>]>([
  [
    "in memory",
    () =>
      Promise.resolve([
        new InMemoryAgentRunner({ images }),
        () => Promise.resolve(),
      ]),
  ],
  [
    "in Postgres",
    async () => {
      const { pool, drop } = await createTestSchema();
      const runner = new PostgresAgentRunner({ pool, images });
      await runner.migrate();
      return [runner, drop];
    },
  ],
])("AG-UI before and since 1.0, chats %s", (_, create) => {
  let runner: AgentRunner;
  let drop: () => Promise<void>;
  let server: Server;
  let base: string;
  let script: Script;
  let modernEvents: Loose[];
  let scripted: ScriptedAgent;
  let threadId: string;
  let count = 0;

  beforeAll(async () => {
    [runner, drop] = await create();
    const oldAgent = new ScriptedAgent((emit, signal) => script(emit, signal));
    oldAgent.clone = () => {
      scripted = new ScriptedAgent((emit, signal) => script(emit, signal));
      return scripted;
    };
    const newAgent = new ModernAgent([]);
    newAgent.clone = () => new ModernAgent(modernEvents) as never;
    const runtime = new AjoraRuntime({
      authenticate: () => ({ id: "7" }),
      runner,
      agents: {
        old: oldAgent,
        modern: newAgent,
        older: new OlderAgent() as never,
      },
    });
    const app = express();
    app.use(toExpress(createAjoraHandler(runtime)));
    server = app.listen(0);
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    server.closeAllConnections();
    server.close();
    await runner.shutdown();
    await drop();
  });
  let warnings: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    threadId = `versions-${(count += 1)}`;
    script = (emit) => say(emit, `a-${threadId}`, "A leaf.");
    modernEvents = answer(`a-${threadId}`, "A leaf.");
    // The new client warns about whatever it had to convert or strip.
    warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  const oldClient = (agent = "old") =>
    new OldClient({ url: `${base}/agent/${agent}/run`, threadId });
  const newClient = (agent = "old") =>
    new NewClient({ url: `${base}/agent/${agent}/run`, threadId });
  const history = async (protocolVersion?: string) => {
    const response = await fetch(`${base}/agent/old/history`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ threadId, protocolVersion }),
    });
    return ((await response.json()) as { messages: Loose[] }).messages;
  };
  const send = async (
    client: OldClient | NewClient,
    id: string,
    content: unknown,
  ) => {
    const events: Loose[] = [];
    client.addMessage({ id, role: "user", content } as never);
    await (client as OldClient).runAgent(
      {},
      { onEvent: ({ event }) => void events.push(event as never) },
    );
    return events;
  };

  it("answers a new client that sends only what 1.0 requires", async () => {
    const response = await fetch(`${base}/agent/old/run`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        protocolVersion: "1.0",
        threadId,
        runId: `r-${threadId}`,
        forwardedProps: null,
        messages: [{ id: "u", role: "user", content: "Hi" }],
      }),
    });
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("RUN_FINISHED");
  });

  it("takes a photo from either client and shows it to both", async () => {
    const question = { type: "text", text: "What is it?" };
    await send(newClient(), "u-new", [newPhoto, question]);
    // Whichever client sent it, an agent gets the same.
    expect(scripted.input!.messages[0].content).toEqual([newPhoto, question]);

    const client = oldClient();
    client.setMessages((await history()) as never);
    script = (emit) => say(emit, `b-${threadId}`, "Another.");
    await send(client, "u-old", [oldPhoto, question]);
    expect(scripted.input!.messages.at(-1)!.content).toEqual([
      newPhoto,
      question,
    ]);

    const photos = (messages: Loose[]) =>
      messages
        .filter(({ role }) => role === "user")
        .map(({ content }) => (content as Loose[])[0]);
    expect(photos(await history())).toEqual([oldPhoto, oldPhoto]);
    expect(photos(await history("1.0"))).toEqual([newPhoto, newPhoto]);
    expect(warnings).not.toHaveBeenCalled();
  });

  it("refuses the photo of someone else in the new format too", async () => {
    const source = { ...newPhoto.source, value: PHOTO.replace("/7/", "/8/") };
    const client = newClient();
    vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(
      send(client, "u", [{ ...newPhoto, source }]),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("gives a photo to agents built with 1.x in their format", async () => {
    await send(oldClient("modern"), "u", [oldPhoto]);
    const { messages } = ModernAgent.seen.at(-1) as { messages: Loose[] };
    expect(messages[0].content).toEqual([newPhoto]);
  });

  it("shows the reasoning of a new agent to both clients", async () => {
    modernEvents = [
      ...reasoning(`t-${threadId}`, "It is ", "green."),
      ...answer(`a-${threadId}`, "A leaf."),
    ];
    const modern = newClient("modern");
    await send(modern, "u1", "What is it?");
    expect(modern.messages.map(({ role }) => role)).toEqual([
      "user",
      "reasoning",
      "assistant",
    ]);
    // History has the same messages, so the app shows none of them twice.
    const saved = await history("1.0");
    expect(saved.map(({ id, role, content }) => [id, role, content])).toEqual([
      ["u1", "user", "What is it?"],
      [`t-${threadId}`, "reasoning", "It is green."],
      [`a-${threadId}`, "assistant", "A leaf."],
    ]);
    expect(warnings).not.toHaveBeenCalled();

    const older = await history();
    expect(older).toHaveLength(2);
    expect(older[1].thinking).toEqual({ text: "It is green." });

    threadId += "-old";
    modernEvents = [...reasoning("t", "Hm"), ...answer("a", "A leaf.")];
    const events = await send(oldClient("modern"), "u2", "What is it?");
    const types = events.map(({ type }) => type);
    expect(types).toContain("THINKING_TEXT_MESSAGE_CONTENT");
    expect(types.join()).not.toContain("REASONING");
    expect(types.at(-1)).toBe("RUN_FINISHED");
  });

  it("keeps the times of reasoning in the history", async () => {
    const [start, ...rest] = reasoning("t", "Hm");
    const end = rest.pop()!;
    modernEvents = [
      { ...start, timestamp: 1000 },
      ...rest,
      { ...end, timestamp: 3000 },
      ...answer("a", "A leaf."),
    ];
    await send(newClient("modern"), "u", "What is it?");
    const [, thought] = await history("1.0");
    expect(thought.metadata).toEqual({ startedAt: 1000, endedAt: 3000 });
  });

  it("continues a chat whose reasoning the new client sends back", async () => {
    modernEvents = [...reasoning("t", "Hm"), ...answer("a1", "A leaf.")];
    const client = newClient("modern");
    await send(client, "u1", "What is it?");
    modernEvents = answer("a2", "Yes.");
    await send(client, "u2", "Sure?");
    const { messages } = ModernAgent.seen.at(-1) as { messages: Loose[] };
    expect(messages.map(({ id }) => id)).toEqual(["u1", "a1", "u2"]);
  });

  it("shows the thinking of an old agent as reasoning", async () => {
    const client = newClient("older");
    await send(client, "u", "What is it?");
    const live = client.messages.find(({ role }) => role === "reasoning");
    expect(live?.content).toBe("Hm");
    const saved = await history("1.0");
    expect(saved[1]).toMatchObject({ id: live?.id, role: "reasoning" });
    expect(warnings).not.toHaveBeenCalled();
  });

  it("closes reasoning that was cut off by a stop", async () => {
    ModernAgent.hold = true;
    modernEvents = reasoning("t", "Hm").slice(0, 3);
    const starter = newClient("modern");
    const running = send(starter, "u", "Think");
    await until(() => runner.isRunning({ threadId }), "the run");
    const clients = [oldClient(), newClient()] as const;
    const joined = clients.map((client) =>
      (client as OldClient).connectAgent({}),
    );
    const hasThought = () => JSON.stringify(starter.messages).includes("Hm");
    await until(hasThought, "the thought");
    await runner.stop({ threadId, user: { id: "7" } });
    ModernAgent.hold = false;
    // A client rejects a run that ends with something still open.
    const events = await running;
    await Promise.all(joined);
    expect(events.slice(-3).map(({ type }) => type)).toEqual([
      "REASONING_MESSAGE_END",
      "REASONING_END",
      "RUN_FINISHED",
    ]);
  });

  it("lets both clients rejoin an answer", async () => {
    script = talkUntilStopped("Half");
    const running = send(oldClient(), "u", [oldPhoto]);
    await until(() => runner.isRunning({ threadId }), "the run");
    const clients = [oldClient(), newClient()] as const;
    const joined = clients.map((client) =>
      (client as OldClient).connectAgent({}),
    );
    const isJoined = ({ messages }: { messages: unknown[] }) =>
      JSON.stringify(messages).includes("Half");
    await until(() => clients.every(isJoined), "both to rejoin");
    await runner.stop({ threadId, user: { id: "7" } });
    await Promise.all([running, ...joined]);
    const [older, newer] = clients.map(
      ({ messages }) => messages as unknown as Loose[],
    );
    expect(older[0].content).toEqual([oldPhoto]);
    expect(newer[0].content).toEqual([newPhoto]);
    expect(warnings).not.toHaveBeenCalled();
  });

  it("gives media in tool results to those that know it", async () => {
    const toolCallId = "c";
    modernEvents = [
      { type: "TOOL_CALL_START", toolCallId, toolCallName: "look" },
      { type: "TOOL_CALL_END", toolCallId },
      {
        type: "TOOL_CALL_RESULT",
        messageId: "r",
        toolCallId,
        content: [{ type: "text", text: "Found" }, newPhoto],
      },
      ...answer("a", "A leaf."),
    ];
    const events = await send(oldClient("modern"), "u", "Look");
    expect(events.at(-1)?.type).toBe("RUN_FINISHED");
    const result = (await history()).find(({ role }) => role === "tool");
    expect(result?.content).toBe("Found\n[media that is not shown here]");
    const modern = await history("1.0");
    expect(modern.find(({ role }) => role === "tool")?.content).toEqual([
      { type: "text", text: "Found" },
      newPhoto,
    ]);
    const client = newClient("modern");
    client.setMessages(modern as never);
    modernEvents = answer("b", "Yes.");
    await send(client, "u2", "Sure?");
    const { messages } = ModernAgent.seen.at(-1) as { messages: Loose[] };
    expect(messages.find(({ role }) => role === "tool")?.content).toBe(
      "Found\n[media that is not shown here]",
    );
    expect(warnings).not.toHaveBeenCalled();
  });

  it("lets a new client answer a question, and ends it for an old one", async () => {
    const interrupt = { id: "q", reason: "tool_approval" };
    script = () => asking(interrupt);
    const old = await send(oldClient(), "u0", "Remove it");
    expect(old.at(-1)).not.toHaveProperty("outcome");

    const client = newClient();
    await send(client, "u1", "Remove it");
    expect(client.pendingInterrupts).toEqual([interrupt]);
    script = (emit) => say(emit, "a", "Removed.");
    await client.runAgent({
      resume: [{ interruptId: "q", status: "resolved", payload: true }],
    });
    expect(client.messages.at(-1)?.content).toBe("Removed.");
    expect(client.pendingInterrupts).toEqual([]);
  });

  it("shows subagents to those that know them", async () => {
    modernEvents = [
      { type: "SUBAGENT_STARTED", subagentRunId: "s", name: "helper" },
      ...answer("s1", "Helping").map((event) => ({
        ...event,
        subagentRunId: "s",
      })),
      { type: "SUBAGENT_FINISHED", subagentRunId: "s" },
      ...answer("a", "A leaf."),
    ];
    for (const client of [oldClient("modern"), newClient("modern")]) {
      client.threadId = `${threadId}-${client.constructor.name}`;
      const events = await send(client, "u", "Hi");
      expect(events.at(-1)?.type).toBe("RUN_FINISHED");
      const isShown = events.some(({ type }) => type === "SUBAGENT_STARTED");
      expect(isShown).toBe(client instanceof NewClient);
      expect(JSON.stringify(client.messages).includes("Helping")).toBe(isShown);
    }
  });
});
