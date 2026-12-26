// Whole conversations with the demo agent on the real server, with only the
// network left out. They say what the user sees, not how it got there.
import {
  AjoraRuntime,
  createAjoraHandler,
  InMemoryAgentRunner,
} from "@ajora/server";
import { z } from "zod";
import { DemoAgent } from "../../../../../example-server/demo-agent";
import { mediaPart } from "../../ag-ui";
import { toShownMessages } from "../../native/lib/shown-messages";
import { AjoraCore, AjoraCoreRuntimeConnectionStatus } from "../core";

type Agent = NonNullable<ReturnType<AjoraCore["getAgent"]>>;

const PHOTO = "https://files.test/leaf.png";
const photoContent = [
  { type: "text", text: "What is this?" },
  mediaPart(
    { type: "url", value: PHOTO, mimeType: "image/png" },
    { filename: "leaf.png" },
  ),
];

/** What the chat shows for each message. */
function shown(agent: Agent) {
  return toShownMessages(agent.messages).map((message: any) => {
    if (message.role === "tool") return `tool: ${message.content}`;
    const parts = Array.isArray(message.content)
      ? message.content.map((part: any) => part.text ?? `[${part.source.value}]`)
      : [message.content ?? ""];
    const calls = (message.toolCalls ?? []).map(
      (call: any) => `${call.function.name}(${call.function.arguments})`,
    );
    const thoughts = message.thinking ? [`(${message.thinking.text})`] : [];
    return `${message.role}: ${[...thoughts, ...parts, ...calls].filter(Boolean).join(" ")}`;
  });
}

const WEATHER = '{"city":"Addis Ababa","celsius":21,"sky":"clear"}';

describe.each(["rest", "single"] as const)("a conversation, %s", (transport) => {
  let handler: (request: Request) => Promise<Response>;
  /** Changes a response on its way to the app. */
  let network: (response: Response) => Response;
  let core: AjoraCore;
  let agent: Agent;
  const errors: string[] = [];

  /** The app after a fresh start. */
  async function openApp() {
    core = new AjoraCore({
      runtimeUrl: "https://app.test/api",
      runtimeTransport: transport,
      headers: { Authorization: "sara" },
    });
    core.subscribe({ onError: ({ code }) => void errors.push(code) });
    await vi.waitFor(() =>
      expect(core.runtimeConnectionStatus).toBe(
        AjoraCoreRuntimeConnectionStatus.Connected,
      ),
    );
    agent = core.getAgent("default")!;
    agent.threadId = "chat";
  }

  let questions = 0;
  const send = (content: unknown) => {
    agent.addMessage({ id: `q${++questions}`, role: "user", content } as never);
    return core.runAgent({ agent });
  };

  beforeEach(async () => {
    questions = 0;
    errors.length = 0;
    network = (response) => response;
    handler = createAjoraHandler(
      new AjoraRuntime({
        authenticate: (request) => ({
          id: request.headers.get("authorization")!,
        }),
        agents: { default: new DemoAgent({ pace: 1 }) as never },
        runner: new InMemoryAgentRunner({
          images: { isOwnImage: () => true, isStorageUrl: () => true },
        }),
      }),
      { basePath: "/api" },
    );
    vi.stubGlobal("fetch", async (input: RequestInfo | URL, init?: RequestInit) => {
      return network(await handler(new Request(input as string, init)));
    });
    vi.stubGlobal("window", {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    await openApp();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /** The chat as the app has it, and as it is after a fresh start. */
  async function expectChat(expected: string[]) {
    expect(shown(agent)).toEqual(expected);
    await openApp();
    await core.loadHistory({ agent, threadId: "chat" });
    expect(shown(agent)).toEqual(expected);
  }

  it("calls a tool of the server and formats the answer", async () => {
    await send("weather");
    await expectChat([
      "user: weather",
      'assistant: get_weather({"city":"Addis Ababa"})',
      `tool: ${WEATHER}`,
      "assistant: It is **21 °C** and clear in Addis Ababa.",
    ]);
  });

  it("shows what the agent thought, also with a question after it", async () => {
    await send("think");
    await send("weather");
    await expectChat([
      "user: think",
      "assistant: (The user wants to see reasoning. I weigh two options, then pick the shorter one.) I thought about it first. Open the line above to see how.",
      "user: weather",
      'assistant: get_weather({"city":"Addis Ababa"})',
      `tool: ${WEATHER}`,
      "assistant: It is **21 °C** and clear in Addis Ababa.",
    ]);
  });

  it("sends a photo", async () => {
    await send(photoContent);
    await expectChat([
      `user: What is this? [${PHOTO}]`,
      "assistant: I got your photo.",
    ]);
  });

  it("runs a tool of the app and goes on with its result", async () => {
    core.addTool({
      name: "pick_color",
      parameters: z.object({}),
      handler: async () => "green",
    });
    await send("pick_color");
    expect(shown(agent)).toEqual([
      "user: pick_color",
      "assistant: pick_color({})",
      "tool: green",
      "assistant: The app answered: green",
    ]);
  });

  it("answers again in place of the last answer", async () => {
    await send("weather");
    agent.setMessages(agent.messages.slice(0, 1));
    await core.runAgent({ agent });
    await expectChat([
      "user: weather",
      'assistant: get_weather({"city":"Addis Ababa"})',
      `tool: ${WEATHER}`,
      "assistant: It is **21 °C** and clear in Addis Ababa.",
    ]);
  });

  it("stops, keeps what was said and goes on", async () => {
    const run = send("long");
    await vi.waitFor(() => expect(shown(agent)[1]).toContain("Part 1."));
    core.stopAgent({ agent });
    await run;
    const stopped = shown(agent)[1]!;
    expect(stopped).not.toContain("Part 12.");
    expect(errors).toEqual([]);

    await vi.waitFor(() => send("weather"));
    expect(shown(agent).at(-1)).toContain("21 °C");
    expect(agent.isRunning).toBe(false);
  });

  it("reports a failure once and keeps the text before it", async () => {
    await send("break");
    expect(shown(agent)).toEqual([
      "user: break",
      "assistant: This answer stops in the middle of a",
    ]);
    expect(errors).toEqual(["agent_run_error_event"]);
  });

  it("gets the rest of an answer after losing the connection", async () => {
    network = (response) => {
      if (!response.headers.get("content-type")?.includes("event-stream")) {
        return response;
      }
      network = (later) => later;
      const reader = response.body!.getReader();
      let left = 12;
      const cut = new ReadableStream({
        async pull(controller) {
          const { value } = await reader.read();
          if (left-- > 0) return controller.enqueue(value);
          controller.error(new TypeError("Network request failed"));
          await reader.cancel();
        },
      });
      return new Response(cut as never, response);
    };
    await expect(send("long")).rejects.toMatchObject({ kind: "interrupted" });

    await core.connectAgent({ agent });
    expect(shown(agent)).toHaveLength(2);
    expect(shown(agent)[1]).toMatch(/Part 1\..*Part 12\..*connection\.$/s);
  });

  it("joins an answer that is being written after a fresh start", async () => {
    const abandoned = send("long").catch(() => {});
    await vi.waitFor(() => expect(shown(agent)[1]).toContain("Part 1."));
    void agent.detachActiveRun();
    await abandoned;

    await openApp();
    await core.connectAgent({ agent });
    expect(shown(agent)).toHaveLength(2);
    expect(shown(agent)[1]).toMatch(/Part 1\..*Part 12\..*connection\.$/s);
  });

  it("suggests what to ask next", async () => {
    core.addSuggestionsConfig({ available: "always", instructions: "Short." });
    await send("weather");
    await vi.waitFor(() =>
      expect(
        core.getSuggestions("default").suggestions.map(({ title }) => title),
      ).toEqual([
        "Give me a long answer",
        "Think before you answer",
        "Look up the weather",
      ]),
    );
    expect(shown(agent)).toHaveLength(4);
  });
});
