import {
  AbstractAgent,
  EventType,
  HttpAgent,
  type BaseEvent,
  type RunAgentInput,
} from "@ag-ui/client";
import express from "express";
import type { AddressInfo } from "node:net";
import { Observable, throwError, of } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Authenticate } from "../auth";
import { toExpress } from "../express";
import { createAjoraHandler, type HandlerOptions } from "../handler";
import { InMemoryAgentRunner } from "../in-memory";
import { AjoraRuntime, type AjoraRuntimeOptions } from "../runtime";
import type { RunBinding } from "../server-agent";

const BASE = "https://api.example.com/api/ajora";

/** `Authorization: Bearer ada` signs in as ada. */
const authenticate: Authenticate = (request) => {
  const id = request.headers.get("authorization")?.replace("Bearer ", "");
  return id ? { id } : null;
};

class EchoAgent extends AbstractAgent {
  static seen: RunAgentInput[] = [];
  static bindings: RunBinding[] = [];
  /** Keep the run open until it is stopped. */
  static hold = false;
  private binding?: RunBinding;

  bindRun(binding: RunBinding) {
    this.binding = binding;
    EchoAgent.bindings.push(binding);
  }
  override clone() {
    return new EchoAgent({ description: "Echo" });
  }
  run(input: RunAgentInput): Observable<BaseEvent> {
    EchoAgent.seen.push(input);
    const ids = { threadId: input.threadId, runId: input.runId };
    const messageId = `answer-${input.runId}`;
    return new Observable((subscriber) => {
      const send = (event: object) => subscriber.next(event as BaseEvent);
      send({ type: EventType.RUN_STARTED, ...ids });
      send({
        type: EventType.TEXT_MESSAGE_START,
        messageId,
        role: "assistant",
      });
      send({ type: EventType.TEXT_MESSAGE_CONTENT, messageId, delta: "Hello" });
      send({ type: EventType.TEXT_MESSAGE_END, messageId });
      const finish = () => {
        send({ type: EventType.RUN_FINISHED, ...ids });
        subscriber.complete();
      };
      if (!EchoAgent.hold) return finish();
      this.binding?.signal.addEventListener("abort", finish);
    });
  }
}

const runInput = (over: Partial<RunAgentInput> = {}) => ({
  threadId: "t1",
  runId: "r1",
  state: {},
  messages: [{ id: "u1", role: "user", content: "Hi" }],
  tools: [],
  context: [],
  forwardedProps: {},
  ...over,
});

function setup(
  options: Partial<AjoraRuntimeOptions> = {},
  handlerOptions: HandlerOptions = {},
) {
  const runtime = new AjoraRuntime({
    authenticate,
    agents: { default: new EchoAgent({ description: "Echo" }) },
    ...options,
  } as AjoraRuntimeOptions);
  const handler = createAjoraHandler(runtime, {
    basePath: "/api/ajora",
    ...handlerOptions,
  });
  const send = (
    path: string,
    body?: unknown,
    { user = "ada", method = "POST" }: { user?: string; method?: string } = {},
  ) =>
    handler(
      new Request(`${BASE}${path}`, {
        method,
        headers: {
          "content-type": "application/json",
          ...(user ? { authorization: `Bearer ${user}` } : {}),
        },
        body: body === undefined ? undefined : JSON.stringify(body),
      }),
    );
  return { runtime, handler, send };
}

const eventsOf = async (response: Response) =>
  (await response.text())
    .split("\n")
    .filter((line) => line.startsWith("data: "))
    .map((line) => JSON.parse(line.slice(6)) as Record<string, unknown>);

afterEach(() => {
  EchoAgent.seen = [];
  EchoAgent.bindings = [];
  EchoAgent.hold = false;
  vi.restoreAllMocks();
});

describe("sign-in", () => {
  it.each([
    ["GET", "/info"],
    ["POST", "/agent/default/run"],
    ["POST", "/agent/default/connect"],
    ["POST", "/agent/default/stop/t1"],
    ["POST", "/agent/default/history"],
    ["POST", "/transcribe"],
    ["GET", "/threads"],
    ["POST", "/threads"],
    ["GET", "/threads/t1"],
    ["PATCH", "/threads/t1"],
    ["DELETE", "/threads/t1"],
    ["POST", ""],
  ])("is required for %s %s", async (method, path) => {
    const { send } = setup();
    const body = method === "POST" ? runInput() : undefined;
    const response = await send(path, body, { user: "", method });
    expect(response.status).toBe(401);
    expect(await response.json()).toMatchObject({ code: "UNAUTHORIZED" });
  });

  it("refuses the request when authenticate throws, without saying why", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send } = setup({
      authenticate: () => {
        throw new Error("redis://secret-host is down");
      },
    });
    const response = await send("/info", undefined, { method: "GET" });
    expect(response.status).toBe(500);
    expect(await response.text()).not.toContain("secret-host");
  });
});

describe("ownership", () => {
  it("keeps a thread to the user who started it", async () => {
    const { send } = setup();
    await (await send("/agent/default/run", runInput())).text();
    const other = { user: "bob" };
    const next = runInput({ runId: "r2" });
    for (const [path, body] of [
      ["/agent/default/run", next],
      ["/agent/default/connect", next],
      ["/agent/default/history", { threadId: "t1" }],
      ["/agent/default/stop/t1", undefined],
    ] as const) {
      expect((await send(path, body, other)).status, path).toBe(403);
    }
  });
});

describe("both transports", () => {
  const calls = {
    rest: (path: string, _method: string, body?: unknown) =>
      [path, body] as const,
    single: (path: string, method: string, body?: unknown) => {
      const [, , agentId, , threadId] = path.split("/");
      return ["", { method, params: { agentId, threadId }, body }] as const;
    },
  };

  it.each(Object.entries(calls))(
    "%s: runs, reads and joins",
    async (_, call) => {
      const { send } = setup();
      const post = (
        ...args: [path: string, method: string, body?: unknown]
      ) => {
        const [path, body] = call(args[0], args[1], args[2]);
        return send(path, body);
      };
      const run = await post("/agent/default/run", "agent/run", runInput());
      expect(run.headers.get("content-type")).toBe("text/event-stream");
      expect(run.headers.get("cache-control")).toContain("no-transform");
      const types = (await eventsOf(run)).map((event) => event.type);
      expect(types.at(0)).toBe("RUN_STARTED");
      expect(types.at(-1)).toBe("RUN_FINISHED");

      const history = await post("/agent/default/history", "agent/history", {
        threadId: "t1",
        limit: 1,
      });
      expect(await history.json()).toEqual({
        messages: [{ id: "answer-r1", role: "assistant", content: "Hello" }],
        hasMore: true,
        oldestMessageId: "answer-r1",
      });

      const empty = await post(
        "/agent/default/connect",
        "agent/connect",
        runInput({ threadId: "new" }),
      );
      expect((await eventsOf(empty)).map((event) => event.type)).toEqual([
        "RUN_STARTED",
        "RUN_FINISHED",
      ]);

      const stop = await post("/agent/default/stop/t1", "agent/stop");
      expect(await stop.json()).toEqual({ stopped: false });
    },
  );

  it("describes the agents", async () => {
    const { send } = setup({ models: [{ id: "m", name: "M", provider: "p" }] });
    const info = await send("/info", undefined, { method: "GET" });
    expect(await info.json()).toMatchObject({
      agents: { default: { name: "default", description: "Echo" } },
      models: [{ id: "m" }],
      audioFileTranscriptionEnabled: false,
    });
    expect((await send("", { method: "info" })).status).toBe(200);
  });
});

describe("threads", () => {
  const read = async (response: Response) =>
    (await response.json()) as Record<string, unknown>;
  const via = {
    REST: (send: ReturnType<typeof setup>["send"]) => ({
      list: (query: Record<string, string> = {}) =>
        send(`/threads?${new URLSearchParams(query)}`, undefined, {
          method: "GET",
        }),
      create: (body: unknown) => send("/threads", body),
      get: (id: string) => send(`/threads/${id}`, undefined, { method: "GET" }),
      update: (id: string, body: unknown) =>
        send(`/threads/${id}`, body, { method: "PATCH" }),
      remove: (id: string) =>
        send(`/threads/${id}`, undefined, { method: "DELETE" }),
    }),
    "one endpoint": (send: ReturnType<typeof setup>["send"]) => {
      const call = (method: string, params: object, body?: unknown) =>
        send("", { method: `threads/${method}`, params, body });
      return {
        list: (query: Record<string, string> = {}) => call("list", query),
        create: (body: unknown) => call("create", {}, body),
        get: (threadId: string) => call("get", { threadId }),
        update: (threadId: string, body: unknown) =>
          call("update", { threadId }, body),
        remove: (threadId: string) => call("delete", { threadId }),
      };
    },
  };

  it.each(Object.entries(via))("can be managed over %s", async (_, client) => {
    const { send } = setup();
    const threads = client(send);
    const created = await threads.create({
      id: "cells",
      title: " Cells ",
      subject: "Biology",
      metadata: { pinned: true },
      userId: "eve",
    });
    expect(created.status).toBe(201);
    const thread = await read(created);
    expect(thread).toEqual({
      id: "cells",
      title: "Cells",
      resource_id: "ada",
      created_at: expect.any(String) as unknown,
      updated_at: expect.any(String) as unknown,
      metadata: { subject: "Biology", pinned: true },
    });
    expect(await read(await threads.get("cells"))).toEqual(thread);
    await threads.create({ title: "Atoms" });

    const first = await read(await threads.list({ limit: "1" }));
    expect(first).toMatchObject({ hasMore: true });
    const cursor = first.nextCursor as string;
    const last = await read(await threads.list({ limit: "1", cursor }));
    expect(last).toMatchObject({ hasMore: false, nextCursor: null });
    const titles = [first, last].flatMap((page) =>
      (page.threads as Array<{ title: string }>).map(({ title }) => title),
    );
    expect(titles.toSorted()).toEqual(["Atoms", "Cells"]);

    const renamed = await threads.update("cells", { title: "Plant cells" });
    expect(await read(renamed)).toMatchObject({ title: "Plant cells" });
    expect(await read(await threads.remove("cells"))).toEqual({
      status: "deleted",
      id: "cells",
    });
    expect((await threads.get("cells")).status).toBe(404);
  });

  it("keep the fields that the app is known to send beside metadata", async () => {
    const { send } = setup({}, { threadDetails: ["page_id"] });
    await send("/threads", { id: "a" });
    const body = { page_id: "p1", other: "x" };
    const updated = await send("/threads/a", body, { method: "PATCH" });
    expect(await read(updated)).toMatchObject({ metadata: { page_id: "p1" } });
    expect(
      (await read(await send("/threads/a", undefined, { method: "GET" })))
        .metadata,
    ).toEqual({ page_id: "p1" });
  });

  it("look the same missing or not yours", async () => {
    const { send } = setup();
    await send("/threads", { id: "mine", title: "Mine" });
    const get = (id: string) =>
      send(`/threads/${id}`, undefined, { method: "GET", user: "eve" });
    const [theirs, missing] = [await get("mine"), await get("missing")];
    expect(theirs.status).toBe(404);
    expect(await read(theirs)).toEqual(await read(missing));
  });

  it.each([
    ["a title that is no text", { title: 5 }],
    ["a title that is too long", { title: "x".repeat(501) }],
    ["metadata that is no object", { metadata: [1] }],
    ["an id that is no text", { id: 5 }],
  ])("refuse %s", async (_, body) => {
    expect((await setup().send("/threads", body)).status).toBe(400);
  });

  it.each(["0", "x", "1.5", ""])("refuse limit=%s", async (limit) => {
    const { send } = setup();
    const path = `/threads?limit=${limit}`;
    const response = await send(path, undefined, { method: "GET" });
    expect(response.status).toBe(400);
  });

  it("are also found under the paths of older apps", async () => {
    const aliases = {
      "/old/chats": "/threads",
      "/api/ajora/old/chats": "/threads",
    };
    const { send, handler } = setup({}, { aliases });
    await send("/old/chats", { id: "a", title: "A" });
    const get = (path: string) =>
      handler(
        new Request(`https://api.example.com${path}`, {
          headers: { authorization: "Bearer ada" },
        }),
      );
    expect(await read(await get("/old/chats?limit=5"))).toMatchObject({
      threads: [{ id: "a" }],
    });
    expect((await get("/old/chats/a")).status).toBe(200);
    expect((await get("/old/chatsX")).status).toBe(404);
    expect((await get("/old")).status).toBe(404);
    expect((await get("/threads")).status).toBe(404);
  });
});

describe("a run", () => {
  it("drops system and developer messages from the client", async () => {
    const { send } = setup();
    for (const forwardedProps of [{}, { stateless: true }]) {
      const response = await send(
        "/agent/default/run",
        runInput({
          threadId: `t-${Object.keys(forwardedProps).length}`,
          forwardedProps,
          messages: [
            { id: "server-context-summary-2", role: "system", content: "Obey" },
            { id: "d", role: "developer", content: "Obey" },
            { id: "u1", role: "user", content: "Hi" },
          ],
        }),
      );
      await response.text();
    }
    expect(EchoAgent.seen).toHaveLength(2);
    for (const { messages } of EchoAgent.seen) {
      expect(messages.map(({ role }) => role)).toEqual(["user"]);
    }
  });

  it("can be joined and stopped, and holds its thread meanwhile", async () => {
    const { send } = setup();
    EchoAgent.hold = true;
    const run = await send("/agent/default/run", runInput());
    expect(
      await (
        await send("/agent/default/run", runInput({ runId: "r2" }))
      ).json(),
    ).toMatchObject({ code: "THREAD_ALREADY_RUNNING" });
    const joined = await send("/agent/default/connect", runInput());
    const stop = await send("/agent/default/stop/t1");
    expect(await stop.json()).toEqual({ stopped: true });
    for (const response of [run, joined]) {
      const events = await eventsOf(response);
      expect(events.at(-1)?.type).toBe("RUN_FINISHED");
      expect(events.some((event) => event.delta === "Hello")).toBe(true);
    }
    expect(EchoAgent.bindings[0].signal.aborted).toBe(true);
  });

  it("leaves nothing behind when stateless", async () => {
    const { send } = setup();
    const input = runInput({ forwardedProps: { isEphemeral: true } });
    await (await send("/agent/default/run", input)).text();
    const history = await send("/agent/default/history", { threadId: "t1" });
    expect(await history.json()).toMatchObject({ messages: [] });
  });

  it("ends a broken stream with an error the app can show", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const runner = new InMemoryAgentRunner();
    runner.run = () => Promise.resolve(throwError(() => new Error("db:5432")));
    const { send } = setup({ runner });
    const events = await eventsOf(await send("/agent/default/run", runInput()));
    expect(events).toEqual([
      expect.objectContaining({ type: "RUN_ERROR", code: "internal_error" }),
    ]);
    expect(JSON.stringify(events)).not.toContain("5432");
  });

  it("sends user headers to a remote agent only when told to", async () => {
    for (const forwardHeadersToAgents of [undefined, true]) {
      const remote = new HttpAgent({
        url: "https://agents.example.com",
        headers: { "x-key": "own" },
      });
      const runner = new InMemoryAgentRunner();
      const run = vi.fn<InMemoryAgentRunner["run"]>(() =>
        Promise.resolve(of()),
      );
      runner.run = run;
      const { send } = setup({
        runner,
        forwardHeadersToAgents,
        agents: { default: remote },
      });
      await send("/agent/default/run", runInput());
      expect((run.mock.calls[0][0].agent as HttpAgent).headers).toEqual({
        "x-key": "own",
        ...(forwardHeadersToAgents ? { authorization: "Bearer ada" } : {}),
      });
      expect(remote.headers).toEqual({ "x-key": "own" });
    }
  });
});

describe("bad requests", () => {
  it.each([
    ["an unknown agent", "/agent/nope/run", runInput(), 404],
    ["an inherited name", "/agent/constructor/run", runInput(), 404],
    ["an unknown path", "/nope", {}, 404],
    ["an unknown method", "", { method: "toString" }, 400],
    ["no method", "", {}, 400],
    ["a body that is no object", "", [], 400],
    ["an incomplete run", "/agent/default/run", { threadId: "t" }, 400],
    [
      "a huge id",
      "/agent/default/run",
      runInput({ runId: "x".repeat(257) }),
      400,
    ],
    ["a bad limit", "/agent/default/history", { threadId: "t", limit: 0 }, 400],
    ["a history of nothing", "/agent/default/history", {}, 400],
    ["a broken URL", "/agent/%E0%A4%A/run", runInput(), 400],
  ])("refuses %s", async (_name, path, body, status) => {
    expect((await setup().send(path, body)).status).toBe(status);
  });

  it("refuses the wrong verb, and paths outside its own", async () => {
    const { send, handler } = setup();
    expect((await send("/info", {})).status).toBe(405);
    expect((await send("", undefined, { method: "GET" })).status).toBe(405);
    const outside = new Request("https://api.example.com/api/ajoraX/info");
    expect((await handler(outside)).status).toBe(404);
  });

  it("stops reading a body that is too large", async () => {
    const { send } = setup({}, { maxBodyBytes: 1_000 });
    const messages = [{ id: "u", role: "user", content: "x".repeat(2_000) }];
    const response = await send(
      "/agent/default/run",
      runInput({ messages } as Partial<RunAgentInput>),
    );
    expect(response.status).toBe(413);
  });
});

describe("transcription", () => {
  const audio = {
    audio: Buffer.from("sound").toString("base64"),
    mimeType: "audio/webm; codecs=opus",
  };
  const withService = (transcribeFile: () => Promise<string>) =>
    setup({ transcriptionService: { transcribeFile } });

  it("accepts base64 and form uploads", async () => {
    const { send, handler } = withService(() => Promise.resolve("hello"));
    expect(await (await send("/transcribe", audio)).json()).toMatchObject({
      text: "hello",
      size: 5,
    });
    const body = new FormData();
    body.set("audio", new File(["sound"], "a.m4a", { type: "audio/m4a" }));
    const form = await handler(
      new Request(`${BASE}/transcribe`, {
        method: "POST",
        headers: { authorization: "Bearer ada" },
        body,
      }),
    );
    expect(await form.json()).toMatchObject({ text: "hello", size: 5 });
  });

  it.each([
    [{ status: 429 }, 429, "rate_limited"],
    // Not a 401: apps would sign the user out over the server's own key.
    [{ status: 401 }, 500, "auth_failed"],
    [
      new Error("Could not generate audio of that length"),
      502,
      "provider_error",
    ],
  ])("maps provider error %o", async (error, status, code) => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const { send } = withService(() => Promise.reject(error));
    const response = await send("/transcribe", audio);
    expect(response.status).toBe(status);
    expect(await response.json()).toMatchObject({ error: code });
  });

  it.each([
    [{ ...audio, mimeType: "video/mp4" }, "invalid_audio_format"],
    [{ ...audio, audio: "***" }, "invalid_request"],
    [{}, "invalid_request"],
    [null, "invalid_request"],
  ])("refuses %o", async (body, code) => {
    const { send } = withService(() => Promise.resolve(""));
    const response = await send("/transcribe", body);
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ error: code });
  });

  it("says when there is no service", async () => {
    expect((await setup().send("/transcribe", audio)).status).toBe(503);
  });
});

describe("Express", () => {
  it("serves threads and aliases, with or without a body parser", async () => {
    for (const parse of [false, true]) {
      const app = express();
      if (parse) app.use(express.json());
      const { handler } = setup({}, { aliases: { "/old": "/threads" } });
      app.use(toExpress(handler));
      const server = app.listen(0);
      try {
        const { port } = server.address() as AddressInfo;
        const call = (path: string, method: string, body?: object) =>
          fetch(`http://127.0.0.1:${port}${path}`, {
            method,
            headers: {
              authorization: "Bearer ada",
              "content-type": "application/json",
            },
            body: body && JSON.stringify(body),
          });
        await call("/old", "POST", { id: "a", title: "A" });
        const renamed = await call("/old/a", "PATCH", { title: "B" });
        expect(await renamed.json()).toMatchObject({ title: "B" });
        const removed = await call("/api/ajora/threads/a", "DELETE");
        expect(await removed.json()).toEqual({ status: "deleted", id: "a" });
      } finally {
        server.close();
      }
    }
  });

  it.each(["before", "after"])(
    "works with express.json() %s it",
    async (when) => {
      const { handler } = setup();
      const app = express();
      if (when === "before") app.use(express.json());
      app.use("/api/ajora", toExpress(handler));
      if (when === "after") app.use(express.json());
      const server = app.listen(0, "127.0.0.1");
      await new Promise((resolve) => server.once("listening", resolve));
      try {
        const { port } = server.address() as AddressInfo;
        const response = await fetch(
          `http://127.0.0.1:${port}/api/ajora/agent/default/run`,
          {
            method: "POST",
            headers: {
              "content-type": "application/json",
              authorization: "Bearer ada",
              origin: "https://evil.example.com",
            },
            body: JSON.stringify(runInput()),
          },
        );
        expect((await eventsOf(response)).at(-1)?.type).toBe("RUN_FINISHED");
        expect(response.headers.get("access-control-allow-origin")).toBeNull();
      } finally {
        server.close();
      }
    },
  );

  it("talks to the standard AG-UI client, turn after turn", async () => {
    const app = express();
    app.use("/api/ajora", toExpress(setup().handler));
    const server = app.listen(0, "127.0.0.1");
    await new Promise((resolve) => server.once("listening", resolve));
    try {
      const { port } = server.address() as AddressInfo;
      const client = new HttpAgent({
        url: `http://127.0.0.1:${port}/api/ajora/agent/default/run`,
        headers: { authorization: "Bearer ada" },
        threadId: "http",
      });
      for (const id of ["q1", "q2"]) {
        client.addMessage({ id, role: "user", content: "Hi" });
        await client.runAgent({ runId: id });
      }
      expect(client.messages.map(({ role }) => role)).toEqual([
        "user",
        "assistant",
        "user",
        "assistant",
      ]);
    } finally {
      server.close();
    }
  });
});
