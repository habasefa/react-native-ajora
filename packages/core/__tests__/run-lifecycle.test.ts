import { AbstractAgent, HttpAgent, type Message } from "@ag-ui/client";
import { Observable } from "rxjs";
import { z } from "zod";
import { AjoraCore, AjoraCoreErrorCode } from "../core";
import type { AjoraCoreConfig } from "../core";
import type { FrontendTool, FrontendToolContext } from "../types";
import { waitForCondition } from "./test-utils";

type Call = { name: string; args?: string; id?: string };
type Turn = { calls?: Call[]; text?: string; hang?: boolean };

/**
 * A real HttpAgent (so abort controllers, message handling and run results are
 * AG-UI's own) whose stream is scripted: each run plays the next turn.
 */
class ScriptedAgent extends HttpAgent {
  inputs: any[] = [];
  private callSeq = 0;

  constructor(private script: Turn[] | ((run: number) => Turn)) {
    super({ url: "https://runtime.example", agentId: "test", threadId: "t" });
  }

  run(input: any): Observable<any> {
    const index = this.inputs.push(input) - 1;
    const turn =
      (typeof this.script === "function"
        ? this.script(index)
        : this.script[index]) ?? {};
    const { signal } = this.abortController;
    return new Observable((subscriber) => {
      const { threadId, runId } = input;
      const parentMessageId = `assistant-${index}`;
      subscriber.next({ type: "RUN_STARTED", threadId, runId });
      for (const call of turn.calls ?? []) {
        const toolCallId = call.id ?? `call-${this.callSeq++}`;
        subscriber.next({
          type: "TOOL_CALL_START",
          toolCallId,
          toolCallName: call.name,
          parentMessageId,
        });
        subscriber.next({
          type: "TOOL_CALL_ARGS",
          toolCallId,
          delta: call.args ?? "{}",
        });
        if (!turn.hang) subscriber.next({ type: "TOOL_CALL_END", toolCallId });
      }
      if (turn.hang) {
        signal.addEventListener("abort", () => {
          subscriber.next({ type: "RUN_ERROR", message: "aborted" });
          subscriber.complete();
        });
        return;
      }
      if (turn.text) {
        const messageId = `text-${index}`;
        subscriber.next({
          type: "TEXT_MESSAGE_START",
          messageId,
          role: "assistant",
        });
        subscriber.next({
          type: "TEXT_MESSAGE_CONTENT",
          messageId,
          delta: turn.text,
        });
        subscriber.next({ type: "TEXT_MESSAGE_END", messageId });
      }
      subscriber.next({ type: "RUN_FINISHED", threadId, runId });
      subscriber.complete();
    });
  }

  connect(input: any): Observable<any> {
    return this.run(input);
  }
}

function setup(
  script: Turn[] | ((run: number) => Turn),
  tools: FrontendTool<any>[],
  config: Partial<AjoraCoreConfig> = {},
) {
  const agent = new ScriptedAgent(script);
  const core = new AjoraCore({
    agents__unsafe_dev_only: { test: agent },
    tools,
    ...config,
  });
  const errors: Array<{ code: AjoraCoreErrorCode; context: any; error: Error }> =
    [];
  const ends: Array<{ toolCallId: string; result: string; error?: string }> = [];
  core.subscribe({
    onError: (event) => void errors.push(event),
    onToolExecutionEnd: (event) => void ends.push(event),
  });
  return { agent, core, errors, ends };
}

const toolResults = (messages: Message[]) =>
  messages.filter((m) => m.role === "tool") as Array<{
    toolCallId: string;
    content: string;
  }>;

/** Providers reject a history in which a tool call has zero or two results. */
function expectValidHistory(messages: Message[]) {
  for (const message of messages) {
    if (message.role !== "assistant") continue;
    for (const call of message.toolCalls ?? []) {
      expect(
        toolResults(messages).filter((m) => m.toolCallId === call.id),
      ).toHaveLength(1);
      expect(() => JSON.parse(call.function.arguments)).not.toThrow();
    }
  }
}

const never = () => new Promise<unknown>(() => {});
const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

beforeEach(() => {
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe("stopping a run while a frontend tool executes", () => {
  it("passes the handler a signal that aborts on stop", async () => {
    let context: FrontendToolContext | undefined;
    const { agent, core } = setup(
      [{ calls: [{ name: "slow" }] }],
      [
        {
          name: "slow",
          handler: (_args, _call, ctx) => {
            context = ctx;
            return never();
          },
        },
      ],
    );

    const run = core.runAgent({ agent });
    await waitForCondition(() => context !== undefined);
    expect(context!.signal.aborted).toBe(false);

    void core.stopAgent({ agent });
    expect(context!.signal.aborted).toBe(true);
    await run;
  });

  for (const [label, stop] of [
    ["core.stopAgent", (core: AjoraCore, a: AbstractAgent) => void core.stopAgent({ agent: a })],
    ["agent.abortRun", (_: AjoraCore, a: AbstractAgent) => void a.abortRun()],
  ] as const) {
    it(`${label}: starts no further tool or follow-up and leaves a valid history`, async () => {
      let finishFirst!: (value: string) => void;
      const second = vi.fn(async () => "second");
      const { agent, core, errors, ends } = setup(
        [
          { calls: [{ name: "first" }, { name: "second" }, { name: "server" }] },
          { text: "must not run" },
        ],
        [
          {
            name: "first",
            handler: () => new Promise((resolve) => (finishFirst = resolve)),
          },
          { name: "second", handler: second },
        ],
      );

      const run = core.runAgent({ agent });
      await waitForCondition(() => finishFirst !== undefined);
      stop(core, agent);
      // Valid at once: the user can send the next message right after Stop.
      expectValidHistory(agent.messages);

      // The run ends without waiting for the handler.
      await run;
      finishFirst("late");
      await flush();

      expect(second).not.toHaveBeenCalled();
      expect(agent.inputs).toHaveLength(1);
      expect(toolResults(agent.messages)).toHaveLength(3);
      expectValidHistory(agent.messages);
      expect(ends).toHaveLength(1);
      expect(ends[0]!.error).toMatch(/stopped/i);
      expect(errors).toEqual([]);
    });
  }

  it("holds when the handler rejects because of the signal", async () => {
    let started = false;
    const { agent, core, errors } = setup(
      [{ calls: [{ name: "fetcher" }] }],
      [
        {
          name: "fetcher",
          handler: (_args, _call, { signal }) => {
            started = true;
            return new Promise((_, reject) =>
              signal.addEventListener("abort", () => reject(new Error("abort"))),
            );
          },
        },
      ],
    );
    const run = core.runAgent({ agent });
    await waitForCondition(() => started);
    void core.stopAgent({ agent });
    await run;
    expect(errors).toEqual([]);
    expect(agent.inputs).toHaveLength(1);
    expectValidHistory(agent.messages);
  });

  it("does not run tools of a stream stopped halfway, and repairs its cut-off arguments", async () => {
    const handler = vi.fn(async () => "ok");
    const { agent, core } = setup(
      [{ calls: [{ name: "search", args: '{"q":"par' }], hang: true }],
      [{ name: "search", handler }],
    );
    const run = core.runAgent({ agent });
    await waitForCondition(() =>
      agent.messages.some((m) => m.role === "assistant"),
    );
    await flush();
    void core.stopAgent({ agent });
    await run;
    expect(handler).not.toHaveBeenCalled();
    expect(agent.inputs).toHaveLength(1);
    expectValidHistory(agent.messages);
  });

  it("does not affect a later run on the same agent", async () => {
    let finishFirst!: (value: string) => void;
    const quick = vi.fn(async (_a: any, _c: any, ctx: FrontendToolContext) => {
      finishFirst("late");
      await flush();
      return `aborted=${ctx.signal.aborted}`;
    });
    const { agent, core } = setup(
      [
        { calls: [{ name: "slow" }] },
        { calls: [{ name: "quick" }] },
        { text: "done" },
      ],
      [
        {
          name: "slow",
          handler: () => new Promise((resolve) => (finishFirst = resolve)),
        },
        { name: "quick", handler: quick },
      ],
    );

    const first = core.runAgent({ agent });
    await waitForCondition(() => finishFirst !== undefined);
    void core.stopAgent({ agent });
    agent.addMessage({ id: "u2", role: "user", content: "next" });
    await Promise.all([first, core.runAgent({ agent })]);

    expect(agent.inputs).toHaveLength(3);
    expect(toolResults(agent.messages).map((m) => m.content)).toContain(
      "aborted=false",
    );
    expectValidHistory(agent.inputs[1].messages);
    expectValidHistory(agent.messages);
  });

  it("stops agents that are not HttpAgents through core.stopAgent", async () => {
    let finish!: (value: string) => void;
    const call = {
      id: "a1",
      role: "assistant",
      toolCalls: [
        { id: "c1", type: "function", function: { name: "slow", arguments: "{}" } },
      ],
    };
    const agent: any = {
      agentId: "custom",
      messages: [],
      setMessages: (m: any[]) => (agent.messages = m),
      abortRun: vi.fn(),
      subscribe: () => ({ unsubscribe() {} }),
      runAgent: vi.fn(async () => {
        agent.messages.push(call);
        return { newMessages: [call] };
      }),
    };
    const core = new AjoraCore({
      tools: [
        { name: "slow", handler: () => new Promise((r) => (finish = r)) },
      ],
    });
    const run = core.runAgent({ agent });
    await waitForCondition(() => finish !== undefined);
    void core.stopAgent({ agent });
    await run;
    finish("late");
    await flush();
    expect(agent.abortRun).toHaveBeenCalledTimes(1);
    expect(agent.runAgent).toHaveBeenCalledTimes(1);
    expectValidHistory(agent.messages);
  });

  it("stops tools started by connectAgent", async () => {
    let started = false;
    const { agent, core } = setup(
      [{ calls: [{ name: "slow" }] }],
      [
        {
          name: "slow",
          handler: () => {
            started = true;
            return never();
          },
        },
      ],
    );
    const connected = core.connectAgent({ agent });
    await waitForCondition(() => started);
    void core.stopAgent({ agent });
    await connected;
    expect(agent.inputs).toHaveLength(1);
    expectValidHistory(agent.messages);
  });
});

describe("moving an agent to another thread", () => {
  it("ends the tool that waits there without touching the new thread", async () => {
    let signal!: AbortSignal;
    const { agent, core, errors } = setup(
      [{ calls: [{ name: "ask" }] }, { text: "hello" }],
      [
        {
          name: "ask",
          handler: (_args: any, _call: any, context: FrontendToolContext) => {
            signal = context.signal;
            return never();
          },
        } as any,
      ],
    );
    const run = core.runAgent({ agent });
    await waitForCondition(() => !!signal);

    agent.threadId = "other";
    agent.setMessages([]);
    await core.connectAgent({ agent });
    await run;

    expect(signal.aborted).toBe(true);
    expect(agent.messages).toMatchObject([
      { role: "assistant", content: "hello" },
    ]);
    expect(agent.inputs).toHaveLength(2);
    expect(errors).toEqual([]);
  });
});

describe("follow-up runs", () => {
  const ping: FrontendTool = { name: "ping", handler: async () => "pong" };

  it("keep the model and forwarded properties of the original run", async () => {
    const { agent, core } = setup(
      [{ calls: [{ name: "ping" }] }, { calls: [{ name: "ping" }] }, {}],
      [ping],
      { properties: { tenant: "a" } },
    );
    await core.runAgent({ agent, modelId: "model-x" });
    expect(agent.inputs.map((i) => i.forwardedProps)).toEqual(
      Array(3).fill({ tenant: "a", model: "model-x" }),
    );
  });

  it("keep the model after connectAgent", async () => {
    const { agent, core } = setup([{ calls: [{ name: "ping" }] }, {}], [ping]);
    await core.connectAgent({ agent, modelId: "model-x" });
    expect(agent.inputs.map((i) => i.forwardedProps.model)).toEqual([
      "model-x",
      "model-x",
    ]);
  });

  it("stop after 25 in a row by default, reporting an error instead of throwing", async () => {
    const { agent, core, errors } = setup(
      // The ceiling keeps the test finite when there is no limit.
      (run) => (run < 60 ? { calls: [{ name: "ping" }] } : {}),
      [ping],
    );
    await expect(core.runAgent({ agent })).resolves.toBeDefined();
    expect(agent.inputs).toHaveLength(26);
    expect(errors.map((e) => e.code)).toEqual(["follow_up_limit_reached"]);
    expect(errors[0]!.context).toMatchObject({
      agentId: "test",
      maxFollowUpRuns: 25,
    });
    expectValidHistory(agent.messages);
  });

  it("count per user-initiated run, up to maxFollowUpRuns", async () => {
    const { agent, core, errors } = setup(
      (run) => (run < 60 ? { calls: [{ name: "ping" }] } : {}),
      [ping],
      { maxFollowUpRuns: 2 },
    );
    await core.runAgent({ agent });
    expect(agent.inputs).toHaveLength(3);
    await core.runAgent({ agent });
    expect(agent.inputs).toHaveLength(6);
    expect(errors).toHaveLength(2);
  });

  it("are off with maxFollowUpRuns: 0", async () => {
    const { agent, core } = setup(
      [{ calls: [{ name: "ping" }] }, {}],
      [ping],
      { maxFollowUpRuns: 0 },
    );
    await core.runAgent({ agent });
    expect(agent.inputs).toHaveLength(1);
  });
});

describe("tool arguments", () => {
  const parameters = z.object({
    city: z.string(),
    days: z.coerce.number().default(3),
  });

  it("passes the handler the schema's output, without undeclared keys", async () => {
    const handler = vi.fn(async () => "ok");
    const { agent, core } = setup(
      [{ calls: [{ name: "weather", args: '{"city":"Oslo","days":"5","x":1}' }] }],
      [{ name: "weather", parameters, handler, followUp: false }],
    );
    await core.runAgent({ agent });
    expect((handler.mock.calls as any[])[0][0]).toEqual({ city: "Oslo", days: 5 });
  });

  it("supports async refinements", async () => {
    const handler = vi.fn(async () => "ok");
    const { agent, core } = setup(
      [{ calls: [{ name: "weather", args: '{"city":"Oslo"}' }] }],
      [
        {
          name: "weather",
          parameters: z.object({ city: z.string().refine(async () => true) }),
          handler,
          followUp: false,
        },
      ],
    );
    await core.runAgent({ agent });
    expect(handler).toHaveBeenCalledTimes(1);
  });

  it("answers invalid arguments with an error naming the fields, then lets the model retry", async () => {
    const handler = vi.fn(async () => "sunny");
    const { agent, core, errors, ends } = setup(
      [
        { calls: [{ name: "weather", args: '{"city":7}', id: "bad" }] },
        { calls: [{ name: "weather", args: '{"city":"Oslo"}', id: "good" }] },
        { text: "done" },
      ],
      [{ name: "weather", parameters, handler }],
    );
    await core.runAgent({ agent });

    expect(handler).toHaveBeenCalledTimes(1);
    const results = toolResults(agent.messages);
    expect(results.find((m) => m.toolCallId === "bad")!.content).toMatch(
      /^Error: .*city/s,
    );
    expect(results.find((m) => m.toolCallId === "good")!.content).toBe("sunny");
    expect(errors.map((e) => e.code)).toEqual([
      AjoraCoreErrorCode.TOOL_ARGUMENT_PARSE_FAILED,
    ]);
    expect(errors[0]!.context).toMatchObject({
      toolName: "weather",
      toolCallId: "bad",
    });
    expect(ends[0]!.error).toMatch(/city/);
  });

  it("validates the { toolName, args } object a wildcard tool receives", async () => {
    const handler = vi.fn(async () => "ok");
    const { agent, core, errors } = setup(
      [
        {
          calls: [
            { name: "anything", args: '{"n":"x"}' },
            { name: "anything", args: '{"n":1}' },
          ],
        },
      ],
      [
        {
          name: "*",
          parameters: z.object({
            toolName: z.string(),
            args: z.object({ n: z.number() }),
          }),
          handler,
        },
      ],
    );
    await core.runAgent({ agent });
    expect(handler).toHaveBeenCalledTimes(1);
    expect((handler.mock.calls as any[])[0][0]).toEqual({
      toolName: "anything",
      args: { n: 1 },
    });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.context.toolType).toBe("wildcard");
    expect(toolResults(agent.messages).some((m) => /args\.n/.test(m.content))).toBe(
      true,
    );
  });

  it.each(["", "  \n"])("treats empty arguments (%j) as {}", async (args) => {
    const handler = vi.fn(async () => "ok");
    const { agent, core, errors } = setup(
      [{ calls: [{ name: "now", args }] }],
      [{ name: "now", handler, followUp: false }],
    );
    await core.runAgent({ agent });
    expect((handler.mock.calls as any[])[0][0]).toEqual({});
    expect(errors).toEqual([]);
  });

  it("answers malformed JSON with an error result and still runs the other tools", async () => {
    const handler = vi.fn(async () => "ok");
    const { agent, core, errors } = setup(
      [
        { calls: [{ name: "a", args: "{not json" }, { name: "a", args: "{}" }] },
        { text: "done" },
      ],
      [{ name: "a", handler }],
    );
    await expect(core.runAgent({ agent })).resolves.toBeDefined();
    expect(handler).toHaveBeenCalledTimes(1);
    expect(agent.inputs).toHaveLength(2);
    expect(toolResults(agent.messages)).toHaveLength(2);
    expect(toolResults(agent.messages).some((m) => /^Error: .*JSON/.test(m.content))).toBe(true);
    expect(errors.map((e) => e.code)).toEqual([
      AjoraCoreErrorCode.TOOL_ARGUMENT_PARSE_FAILED,
    ]);
  });
});
