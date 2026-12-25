import {
  EventType,
  verifyEvents,
  type BaseEvent,
  type Interrupt,
  type Message,
  type ResumeEntry,
} from "@ag-ui/client";
import { from, lastValueFrom, toArray } from "rxjs";
import { InMemoryAgentRunner } from "@ajora/server";
import { MastraAgent, type MastraAgentConfig } from "@ajora/server/mastra";
import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import { createTool } from "@mastra/core/tools";
import { afterEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { collect, text, types, until } from "./scripted-agent";

// Real Mastra agents; only the model is made up. vitest.config.mts runs this
// with the earliest and the latest supported version.

type Part = { type: string } & Record<string, unknown>;
interface Call {
  prompt: Array<{ role: string; content: unknown }>;
  tools?: Array<{ name: string }>;
  abortSignal?: AbortSignal;
}

const usage = { inputTokens: 1, outputTokens: 1, totalTokens: 2 };
const words = (...deltas: string[]): Part[] => [
  { type: "text-start", id: "t" },
  ...deltas.map((delta) => ({ type: "text-delta", id: "t", delta })),
  { type: "text-end", id: "t" },
];
const done = (finishReason = "stop"): Part => ({
  type: "finish",
  finishReason,
  usage,
});
const callTool = (toolName: string, input: object): Part[] => [
  {
    type: "tool-call",
    toolCallId: `call-${toolName}`,
    toolName,
    input: JSON.stringify(input),
  },
  done("tool-calls"),
];

/** Answers each call with the next script and records what it was sent. */
function fakeModel(...scripts: Array<Part[] | ((call: Call) => Part[])>) {
  const calls: Call[] = [];
  const doStream = (call: Call) => {
    calls.push(call);
    const script = scripts[calls.length - 1] ?? [done()];
    const parts = typeof script === "function" ? script(call) : script;
    const stream = new ReadableStream({
      start(controller) {
        controller.enqueue({ type: "stream-start", warnings: [] });
        for (const part of parts) controller.enqueue(part);
        if (parts.at(-1)?.type === "finish") return controller.close();
        // The model goes on until it is aborted.
        call.abortSignal?.addEventListener("abort", () =>
          controller.error(new DOMException("Aborted", "AbortError")),
        );
      },
    });
    return Promise.resolve({ stream });
  };
  const model = {
    specificationVersion: "v2",
    provider: "fake",
    modelId: "fake",
    supportedUrls: {},
    doStream,
  };
  return { model, calls };
}

const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aL1kAAAAASUVORK5CYII=",
  "base64",
);
const images = { isOwnImage: () => true, isStorageUrl: () => true };

afterEach(() => vi.restoreAllMocks());

describe("MastraAgent", () => {
  const look = createTool({
    id: "look",
    description: "Looks something up",
    inputSchema: z.object({ q: z.string() }),
    execute: (input) => {
      if (input.q === "broken") throw new Error("db.internal refused");
      return Promise.resolve({ found: input.q });
    },
  });

  const setup = (
    fake: ReturnType<typeof fakeModel>,
    config: Partial<MastraAgentConfig> = {},
  ) => {
    const agent = new MastraAgent({
      agent: new Agent({
        id: "a",
        name: "a",
        instructions: "Be kind.",
        model: fake.model as never,
        tools: { look },
      }),
      images,
      ...config,
    });
    const runner = new InMemoryAgentRunner({ images });
    const user = { id: "7" };
    let turns = 0;
    const send = async (
      messages: Message[],
      tools: Array<{
        name: string;
        description: string;
        parameters: object;
      }> = [],
      resume?: ResumeEntry[],
    ) => {
      const clone = agent.clone();
      const runId = `r${(turns += 1)}`;
      const input = {
        threadId: "t",
        runId,
        messages,
        tools,
        context: [],
        resume,
      };
      clone.threadId = "t";
      const request = { agentId: "a", threadId: "t", user, agent: clone };
      return collect(await runner.run({ ...request, input }));
    };
    return { send, runner, user };
  };
  const ask = (id: string, content: string): Message => ({
    id,
    role: "user",
    content,
  });
  const promptText = (call: Call) => JSON.stringify(call.prompt);
  const field = (events: BaseEvent[], type: EventType, name: string) =>
    events.filter((event) => event.type === type).map((event) => event[name]);

  it("uses a tool, answers, and remembers both on the next turn", async () => {
    const fake = fakeModel(
      callTool("look", { q: "leaf" }),
      [...words("Green ", "leaf."), done()],
      [...words("Yes."), done()],
    );
    const { send } = setup(fake);
    const events = await (await send([ask("u1", "Find a leaf")])).done;
    expect(types(events)).toEqual([
      EventType.RUN_STARTED,
      EventType.TOOL_CALL_START,
      EventType.TOOL_CALL_ARGS,
      EventType.TOOL_CALL_END,
      EventType.TOOL_CALL_RESULT,
      EventType.TEXT_MESSAGE_START,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_CONTENT,
      EventType.TEXT_MESSAGE_END,
      EventType.RUN_FINISHED,
    ]);
    expect(text(events)).toBe("Green leaf.");
    expect(field(events, EventType.TOOL_CALL_RESULT, "content")).toEqual([
      '{"found":"leaf"}',
    ]);

    await (
      await send([ask("u2", "Sure?")])
    ).done;
    const prompt = fake.calls[2].prompt;
    expect(prompt.map(({ role }) => role)).toEqual([
      "system",
      "user",
      "assistant",
      "tool",
      "assistant",
      "user",
    ]);
    expect(promptText(fake.calls[2])).toContain("found");
    expect(promptText(fake.calls[2])).toContain("Green leaf.");
  });

  it("shows a photo to the model", async () => {
    // Mastra reads the bytes it is given through `fetch` again.
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(new Response(PNG)),
    );
    const fake = fakeModel([...words("A dot."), done()]);
    const { send } = setup(fake);
    const value = "https://files.example.com/dot.png";
    const source = { type: "url" as const, value, mimeType: "image/png" };
    const content = [
      { type: "text" as const, text: "What is it?" },
      { type: "image" as const, source },
    ];
    const events = await (
      await send([{ id: "u", role: "user", content }])
    ).done;
    expect(text(events)).toBe("A dot.");
    const sent = fake.calls[0].prompt.at(-1)!.content as Part[];
    const file = sent.find(({ type }) => type === "file")!;
    expect(file.mediaType).toBe("image/png");
    const { data } = file as unknown as { data: Uint8Array | string };
    const bytes = typeof data === "string" ? Buffer.from(data, "base64") : data;
    expect(Buffer.from(bytes)).toEqual(PNG);
  });

  it("hands a tool of the app over to the app", async () => {
    const fake = fakeModel(callTool("pick", { n: 1 }));
    const parameters = {
      type: "object",
      properties: { n: { type: "number" } },
    };
    const { send } = setup(fake);
    const events = await (
      await send(
        [ask("u", "Pick")],
        [{ name: "pick", description: "Picks", parameters }],
      )
    ).done;
    expect(fake.calls).toHaveLength(1);
    expect(fake.calls[0].tools?.map(({ name }) => name)).toContain("pick");
    expect(field(events, EventType.TOOL_CALL_ARGS, "delta")).toEqual([
      '{"n":1}',
    ]);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("goes on after a tool that threw, and hides why", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeModel(callTool("look", { q: "broken" }), [
      ...words("Sorry."),
      done(),
    ]);
    const { send } = setup(fake);
    const events = await (await send([ask("u", "Look")])).done;
    expect(text(events)).toBe("Sorry.");
    const results = field(events, EventType.TOOL_CALL_RESULT, "content");
    expect(results).toHaveLength(1);
    expect(JSON.stringify(events)).not.toContain("db.internal");
  });

  it("keeps the last step for the answer", async () => {
    const again = ({ tools }: Call) =>
      tools?.length
        ? callTool("look", { q: "more" })
        : [...words("Enough."), done()];
    const fake = fakeModel(again, again, again, again);
    const { send } = setup(fake, { maxSteps: 3 });
    const events = await (await send([ask("u", "Look")])).done;
    expect(fake.calls).toHaveLength(3);
    expect(text(events)).toBe("Enough.");
  });

  it("stops the model when the user stops the answer", async () => {
    const fake = fakeModel(words("Half").slice(0, 2));
    const { send, runner, user } = setup(fake);
    const run = await send([ask("u", "Tell me")]);
    await until(() => text(run.events) === "Half", "the first words");
    await runner.stop({ threadId: "t", user });
    const events = await run.done;
    expect(fake.calls[0].abortSignal?.aborted).toBe(true);
    expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
  });

  it("sends reasoning when asked to", async () => {
    const fake = fakeModel([
      { type: "reasoning-start", id: "h" },
      { type: "reasoning-delta", id: "h", delta: "Hm" },
      { type: "reasoning-end", id: "h" },
      ...words("Yes."),
      done(),
    ]);
    const { send, runner, user } = setup(fake, { sendReasoning: true });
    const events = await (await send([ask("u", "Really?")])).done;
    const content = EventType.REASONING_MESSAGE_CONTENT;
    expect(field(events, content, "delta")).toEqual(["Hm"]);
    const { messages } = await runner.getHistory({ threadId: "t", user });
    expect(messages.at(-1)).toMatchObject({
      content: "Yes.",
      thinking: { text: "Hm" },
    });
  });

  it("reports a provider that fails", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const fake = fakeModel([
      { type: "error", error: new Error("key sk-1 refused") },
      done("error"),
    ]);
    const events = await (await setup(fake).send([ask("u", "Hi")])).done;
    expect(events.at(-1)).toMatchObject({ code: "agent_error" });
    expect(JSON.stringify(events)).not.toContain("sk-1");
  });

  describe("that waits for the user", () => {
    const remove = vi.fn(({ id }: { id: string }) =>
      Promise.resolve({ removed: id }),
    );
    const tools = {
      remove: createTool({
        id: "remove",
        description: "Removes a file",
        inputSchema: z.object({ id: z.string() }),
        requireApproval: true,
        execute: (input) => remove(input),
      }),
      choose: createTool({
        id: "choose",
        description: "Lets the user choose",
        inputSchema: z.object({ from: z.string() }),
        suspendSchema: z.object({ options: z.string() }),
        resumeSchema: z.object({ choice: z.string() }),
        execute: async (input, context) => {
          const { resumeData, suspend } = context.agent!;
          if (resumeData) return resumeData;
          await suspend({ options: input.from });
          return undefined;
        },
      }),
    };
    const waiting = (
      fake: ReturnType<typeof fakeModel>,
      { storage = true, helper }: { storage?: boolean; helper?: Agent } = {},
    ) => {
      const agent = new Agent({
        id: "a",
        name: "a",
        instructions: "Be kind.",
        model: fake.model as never,
        tools,
        ...(helper ? { agents: { helper } } : {}),
      });
      if (storage) {
        new Mastra({
          agents: { agent },
          storage: new InMemoryStore(),
          logger: false,
        });
      }
      return setup(fake, { agent, sendSubagents: true });
    };
    const open = (events: BaseEvent[]): Interrupt[] =>
      (events.at(-1) as { outcome?: { interrupts?: Interrupt[] } }).outcome
        ?.interrupts ?? [];
    const reply = (
      [{ id }]: Interrupt[],
      payload?: unknown,
    ): [Message[], [], ResumeEntry[]] => [
      [],
      [],
      [
        payload === undefined
          ? { interruptId: id, status: "cancelled" }
          : { interruptId: id, status: "resolved", payload },
      ],
    ];
    const verify = (events: BaseEvent[]) =>
      lastValueFrom(from(events).pipe(verifyEvents(false), toArray()));
    const removeFile = callTool("remove", { id: "5" });

    afterEach(() => remove.mockClear());

    it("uses a tool once the user approves", async () => {
      const fake = fakeModel(
        removeFile,
        [...words("Removed."), done()],
        [...words("Yes."), done()],
      );
      const { send, runner, user } = waiting(fake);
      const asked = await (await send([ask("u", "Remove it")])).done;
      expect(open(asked)).toEqual([
        expect.objectContaining({
          reason: "tool_approval",
          toolCallId: "call-remove",
          metadata: { toolName: "remove", args: { id: "5" } },
        }),
      ]);
      expect(open(asked)[0].responseSchema).toMatchObject({ type: "object" });
      expect(remove).not.toHaveBeenCalled();
      const history = await runner.getHistory({ threadId: "t", user });
      expect(history.interrupts).toEqual(open(asked));

      const answered = reply(open(asked), { approved: true });
      const events = await (await send(...answered)).done;
      expect(remove).toHaveBeenCalledTimes(1);
      expect(text(events)).toBe("Removed.");
      await verify(events);
      // A second tap, or someone who saw the request, changes nothing.
      await expect(send(...answered)).rejects.toMatchObject({ status: 409 });

      await (
        await send([ask("u2", "Sure?")])
      ).done;
      expect(promptText(fake.calls[2])).toContain("removed");
      expect(remove).toHaveBeenCalledTimes(1);
    });

    it.each([
      ["declines", { approved: false }],
      ["answers unclearly", {}],
      ["cancels", undefined],
    ])("does not use the tool when the user %s", async (_, payload) => {
      const fake = fakeModel(removeFile, [...words("I kept it."), done()]);
      const { send } = waiting(fake);
      const asked = await (await send([ask("u", "Remove it")])).done;
      const events = await (await send(...reply(open(asked), payload))).done;
      expect(remove).not.toHaveBeenCalled();
      expect(types(events)).toContain(EventType.TOOL_CALL_RESULT);
      expect(text(events)).toBe("I kept it.");
    });

    it("answers another question instead", async () => {
      const fake = fakeModel(removeFile, [...words("Hello."), done()]);
      const { send } = waiting(fake);
      const asked = await (await send([ask("u", "Remove it")])).done;
      const events = await (await send([ask("u2", "Hi")])).done;
      expect(text(events)).toBe("Hello.");
      await expect(
        send(...reply(open(asked), { approved: true })),
      ).rejects.toMatchObject({ code: "INTERRUPT_NOT_OPEN" });
      expect(remove).not.toHaveBeenCalled();
    });

    it("asks for one approval after the other", async () => {
      const both = ["1", "2"].map((id) => ({
        type: "tool-call",
        toolCallId: `c${id}`,
        toolName: "remove",
        input: JSON.stringify({ id }),
      }));
      const fake = fakeModel(
        [...both, done("tool-calls")],
        [...words("Both."), done()],
      );
      const { send } = waiting(fake);
      let events = await (await send([ask("u", "Remove both")])).done;
      for (const id of ["c1", "c2"]) {
        expect(open(events).map(({ toolCallId }) => toolCallId)).toEqual([id]);
        const answered = reply(open(events), { approved: true });
        events = await (await send(...answered)).done;
      }
      expect(remove).toHaveBeenCalledTimes(2);
      expect(text(events)).toBe("Both.");
    });

    it("gives a tool what the user chose", async () => {
      const chosen = [...words("Red it is."), done()];
      const fake = fakeModel(callTool("choose", { from: "red, blue" }), chosen);
      const { send } = waiting(fake);
      const asked = await (await send([ask("u", "A colour")])).done;
      expect(open(asked)[0]).toMatchObject({
        reason: "input_required",
        metadata: { details: { options: "red, blue" } },
      });
      const events = await (
        await send(...reply(open(asked), { choice: "red" }))
      ).done;
      expect(field(events, EventType.TOOL_CALL_RESULT, "content")).toEqual([
        '{"choice":"red"}',
      ]);
      expect(text(events)).toBe("Red it is.");
    });

    it("ends quietly when the user does not want to choose", async () => {
      const fake = fakeModel(callTool("choose", { from: "red, blue" }));
      const { send } = waiting(fake);
      const asked = await (await send([ask("u", "A colour")])).done;
      const events = await (await send(...reply(open(asked)))).done;
      expect(events.at(-1)?.type).toBe(EventType.RUN_FINISHED);
      expect(types(events)).toContain(EventType.TOOL_CALL_RESULT);
      expect(open(events)).toEqual([]);
    });

    it("fails at once when Mastra cannot keep the run", async () => {
      const log = vi.spyOn(console, "error").mockImplementation(() => {});
      const { send } = waiting(fakeModel(removeFile), { storage: false });
      const events = await (await send([ask("u", "Remove it")])).done;
      expect(events.at(-1)?.type).toBe(EventType.RUN_ERROR);
      expect(String(log.mock.calls[0])).toContain("storage");
    });

    const helperWith = (fake: ReturnType<typeof fakeModel>) =>
      new Agent({
        id: "helper",
        name: "helper",
        description: "Helps",
        instructions: "Help.",
        maxRetries: 0,
        model: fake.model as never,
        tools,
      });
    const delegate = callTool("agent-helper", { prompt: "Remove 5" });

    it("shows what a subagent does and asks on its behalf", async () => {
      const helper = helperWith(
        fakeModel(removeFile, [...words("Helper text."), done()]),
      );
      const fake = fakeModel(delegate, [...words("All done."), done()]);
      const { send, runner, user } = waiting(fake, { helper });
      const asked = await (await send([ask("u", "Remove it")])).done;
      await verify(asked);
      const [interrupt] = open(asked);
      expect(interrupt.metadata).toEqual({
        toolName: "remove",
        args: { id: "5" },
      });
      expect(
        asked.find(({ type }) => type === EventType.SUBAGENT_FINISHED),
      ).toMatchObject({
        outcome: { type: "suspended", interruptIds: [interrupt.id] },
      });

      const events = await (
        await send(...reply([interrupt], { approved: true }))
      ).done;
      await verify(events);
      expect(remove).toHaveBeenCalledTimes(1);
      const said = events.filter(
        ({ type }) => type === EventType.TEXT_MESSAGE_CONTENT,
      );
      expect(said.map((e) => [e.delta, Boolean(e.subagentRunId)])).toEqual([
        ["Helper text.", true],
        ["All done.", false],
      ]);
      const { messages } = await runner.getHistory({ threadId: "t", user });
      const saved = messages.filter(
        ({ content }) => content === "Helper text.",
      );
      expect(saved).toHaveLength(1);
      expect(saved[0]).toHaveProperty("subagentRunId");
    });

    it("goes on after a subagent that failed, and hides why", async () => {
      vi.spyOn(console, "error").mockImplementation(() => {});
      const helper = helperWith(
        fakeModel([
          { type: "error", error: new Error("key sk-1 refused") },
          done("error"),
        ]),
      );
      const fake = fakeModel(delegate, [...words("Sorry."), done()]);
      const { send } = waiting(fake, { helper });
      const events = await (await send([ask("u", "Remove it")])).done;
      await verify(events);
      expect(types(events)).toContain(EventType.SUBAGENT_ERROR);
      expect(text(events)).toBe("Sorry.");
      expect(JSON.stringify(events)).not.toContain("sk-1");
    });
  });
});
