import { ProxiedAjoraRuntimeAgent } from "../agent";
import { AjoraError } from "../../shared";

const REST_URL = "https://runtime.example/rest";
const SINGLE_URL = "https://runtime.example/single";

const okJson = (payload: unknown): Response =>
  ({
    ok: true,
    status: 200,
    json: vi.fn().mockResolvedValue(payload),
  }) as unknown as Response;

const errJson = (status: number, body: unknown = {}): Response =>
  new Response(JSON.stringify(body), { status });

describe("ProxiedAjoraRuntimeAgent.fetchHistory", () => {
  const originalFetch = global.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    (global as unknown as { fetch: typeof fetch }).fetch =
      fetchMock as unknown as typeof fetch;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    (global as unknown as { fetch: typeof fetch }).fetch = originalFetch;
  });

  describe("REST transport", () => {
    it("POSTs to /agent/{id}/history with the request body", async () => {
      const agent = new ProxiedAjoraRuntimeAgent({
        runtimeUrl: REST_URL,
        agentId: "assistant",
        headers: { Authorization: "Bearer t" },
        transport: "rest",
      });

      fetchMock.mockResolvedValueOnce(
        okJson({
          messages: [{ id: "u1", role: "user", content: "hi" }],
          hasMore: false,
          oldestMessageId: "u1",
        }),
      );

      const result = await agent.fetchHistory({
        threadId: "thread-1",
        beforeMessageId: "m5",
        limit: 25,
      });

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(`${REST_URL}/agent/assistant/history`);
      expect(init.method).toBe("POST");

      const body = JSON.parse(init.body as string);
      expect(body).toEqual({
        protocolVersion: "1.0",
        threadId: "thread-1",
        beforeMessageId: "m5",
        limit: 25,
      });

      const headers = new Headers(init.headers as Record<string, string>);
      expect(headers.get("authorization")).toBe("Bearer t");
      expect(headers.get("content-type")).toBe("application/json");

      expect(result.messages).toHaveLength(1);
      expect(result.hasMore).toBe(false);
      expect(result.oldestMessageId).toBe("u1");
    });
  });

  describe("Single endpoint transport", () => {
    it("POSTs an envelope with method=agent/history to the runtime URL", async () => {
      const agent = new ProxiedAjoraRuntimeAgent({
        runtimeUrl: SINGLE_URL,
        agentId: "assistant",
        headers: { Authorization: "Bearer t" },
        transport: "single",
      });

      fetchMock.mockResolvedValueOnce(
        okJson({
          messages: [],
          hasMore: false,
          oldestMessageId: null,
        }),
      );

      await agent.fetchHistory({ threadId: "thread-1" });

      const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
      expect(url).toBe(SINGLE_URL);

      const body = JSON.parse(init.body as string);
      expect(body).toEqual({
        method: "agent/history",
        params: { agentId: "assistant" },
        body: {
          protocolVersion: "1.0",
          threadId: "thread-1",
          beforeMessageId: undefined,
          limit: undefined,
        },
      });
    });
  });

  describe("Error mapping", () => {
    it("reports an expired session", async () => {
      const agent = new ProxiedAjoraRuntimeAgent({
        runtimeUrl: REST_URL,
        agentId: "assistant",
        transport: "rest",
      });
      fetchMock.mockResolvedValueOnce(errJson(401, { message: "Unauthorized" }));

      await expect(
        agent.fetchHistory({ threadId: "thread-1" }),
      ).rejects.toMatchObject({
        kind: "unauthorized",
        status: 401,
        message: "Unauthorized",
      });
    });

    it("reports a missing permission", async () => {
      const agent = new ProxiedAjoraRuntimeAgent({
        runtimeUrl: REST_URL,
        agentId: "assistant",
        transport: "rest",
      });
      fetchMock.mockResolvedValueOnce(errJson(403, { message: "Forbidden" }));

      await expect(
        agent.fetchHistory({ threadId: "thread-1" }),
      ).rejects.toMatchObject({ kind: "forbidden", status: 403 });
    });

    describe("temporary failures", () => {
      beforeEach(() => void vi.useFakeTimers());
      afterEach(() => void vi.useRealTimers());

      const createAgent = () =>
        new ProxiedAjoraRuntimeAgent({
          runtimeUrl: REST_URL,
          agentId: "assistant",
          transport: "rest",
        });
      const page = { messages: [], hasMore: false, oldestMessageId: null };

      it("retries twice, then reports the lost connection", async () => {
        fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
        const result = createAgent()
          .fetchHistory({ threadId: "thread-1" })
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(5_000);
        const error = await result;
        expect(error).toBeInstanceOf(AjoraError);
        expect(error).toMatchObject({ kind: "network", status: undefined });
        expect(fetchMock).toHaveBeenCalledTimes(3);
      });

      it("succeeds when a retry does", async () => {
        fetchMock
          .mockResolvedValueOnce(errJson(503, {}))
          .mockResolvedValueOnce(okJson(page));
        const result = createAgent().fetchHistory({ threadId: "thread-1" });
        await vi.advanceTimersByTimeAsync(1_000);
        await expect(result).resolves.toEqual(page);
      });

      it("leaves a long rate limit to the user", async () => {
        fetchMock.mockResolvedValue(
          new Response("{}", { status: 429, headers: { "Retry-After": "60" } }),
        );
        await expect(
          createAgent().fetchHistory({ threadId: "thread-1" }),
        ).rejects.toMatchObject({ kind: "rate_limit", retryAfterMs: 60_000 });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it("stops waiting when the request is aborted", async () => {
        fetchMock.mockRejectedValue(new Error("ECONNREFUSED"));
        const controller = new AbortController();
        const result = createAgent()
          .fetchHistory({ threadId: "thread-1", signal: controller.signal })
          .catch((e) => e);
        await vi.advanceTimersByTimeAsync(10);
        controller.abort();
        expect(await result).toMatchObject({ kind: "aborted" });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });

      it("never sends a thread creation twice", async () => {
        fetchMock.mockRejectedValue(new Error("ECONNRESET"));
        await expect(createAgent().createThread({})).rejects.toMatchObject({
          kind: "network",
        });
        expect(fetchMock).toHaveBeenCalledTimes(1);
      });
    });

    it("throws when the response payload is malformed", async () => {
      const agent = new ProxiedAjoraRuntimeAgent({
        runtimeUrl: REST_URL,
        agentId: "assistant",
        transport: "rest",
      });
      fetchMock.mockResolvedValueOnce(okJson({ wrong: "shape" }));

      await expect(
        agent.fetchHistory({ threadId: "thread-1" }),
      ).rejects.toMatchObject({
        kind: "protocol",
        message: expect.stringContaining("malformed"),
      });
    });
  });
});
