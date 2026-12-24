import { AjoraCore, AjoraCoreErrorCode } from "../core";

const URL_A = "https://a.example";
const URL_B = "https://b.example";

const info = (agentId = "remote") =>
  new Response(JSON.stringify({ version: "1", agents: { [agentId]: {} } }));
const failure = (status: number) => new Response("{}", { status });
const offline = () => Promise.reject(new Error("Network request failed"));

describe("runtime connection recovery", () => {
  const originalFetch = global.fetch;
  let fetchMock: ReturnType<typeof vi.fn>;
  let cores: AjoraCore[];

  beforeEach(() => {
    vi.useFakeTimers();
    vi.stubGlobal("window", {});
    vi.spyOn(console, "warn").mockImplementation(() => {});
    // Longest delay the jitter allows.
    vi.spyOn(Math, "random").mockReturnValue(1);
    fetchMock = vi.fn();
    global.fetch = fetchMock as any;
    cores = [];
  });

  afterEach(() => {
    cores.forEach((core) => core.setRuntimeUrl(undefined));
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    global.fetch = originalFetch;
  });

  function connect(config: Record<string, unknown> = {}) {
    const core = new AjoraCore({ runtimeUrl: URL_A, ...config });
    cores.push(core);
    const statuses: string[] = [];
    const errors: AjoraCoreErrorCode[] = [];
    core.subscribe({
      onRuntimeConnectionStatusChanged: ({ status }) =>
        void statuses.push(status),
      onError: ({ code }) => void errors.push(code),
    });
    return { core, statuses, errors };
  }
  const settle = () => vi.advanceTimersByTimeAsync(0);

  it("reconnects by itself once the network is back", async () => {
    fetchMock.mockImplementation(offline);
    const { core, statuses, errors } = connect();
    await settle();
    expect(core.runtimeConnectionStatus).toBe("error");

    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockImplementation(async () => info());
    await vi.advanceTimersByTimeAsync(2_000);
    expect(core.runtimeConnectionStatus).toBe("connected");
    expect(core.getAgent("remote")).toBeDefined();

    // Background attempts stay quiet: one status change and one error.
    expect(statuses).toEqual(["connecting", "error", "connected"]);
    expect(errors).toEqual([AjoraCoreErrorCode.RUNTIME_INFO_FETCH_FAILED]);

    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it.each(["rest", "single"])(
    "gives up on a %s request without an answer, and tries again",
    async (runtimeTransport) => {
      fetchMock.mockImplementationOnce(() => new Promise(() => {}));
      fetchMock.mockImplementation(async () => info());
      const { core } = connect({ runtimeTransport });
      await vi.advanceTimersByTimeAsync(14_999);
      expect(core.runtimeConnectionStatus).toBe("connecting");
      await vi.advanceTimersByTimeAsync(1);
      expect(core.runtimeConnectionStatus).toBe("error");
      expect(fetchMock.mock.calls[0]![1].signal.aborted).toBe(true);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(core.runtimeConnectionStatus).toBe("connected");
    },
  );

  it("doubles the delay from 1 s up to 30 s", async () => {
    const times: number[] = [];
    fetchMock.mockImplementation(() => {
      times.push(Date.now());
      return offline();
    });
    connect();
    await vi.advanceTimersByTimeAsync(125_000);
    const gaps = times.slice(1).map((time, i) => time - times[i]!);
    expect(gaps.slice(0, 7)).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000,
    ]);
  });

  it("spreads clients with jitter, by at most half the delay", async () => {
    vi.mocked(Math.random).mockReturnValue(0);
    fetchMock.mockImplementation(offline);
    connect();
    await vi.advanceTimersByTimeAsync(499);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([400, 401, 403, 404])("does not retry a %i", async (status) => {
    fetchMock.mockImplementation(async () => failure(status));
    const { core } = connect();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(core.runtimeConnectionStatus).toBe("error");
  });

  it.each([408, 429, 500, 503])("retries a %i", async (status) => {
    fetchMock.mockImplementationOnce(async () => failure(status));
    fetchMock.mockImplementation(async () => info());
    const { core } = connect();
    await vi.advanceTimersByTimeAsync(1_000);
    expect(core.runtimeConnectionStatus).toBe("connected");
  });

  it("reports an error that ends the retries", async () => {
    fetchMock.mockImplementationOnce(offline);
    fetchMock.mockImplementation(async () => failure(401));
    const { errors } = connect();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(errors).toHaveLength(2);
  });

  it("tries again at once when the headers change after a failure", async () => {
    fetchMock.mockImplementation(async (_url: string, init: any) =>
      init.headers.Authorization === "new" ? info() : failure(401),
    );
    const { core } = connect({ headers: { Authorization: "old" } });
    await settle();
    core.setHeaders({ Authorization: "old" });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    core.setHeaders({ Authorization: "new" });
    await settle();
    expect(core.runtimeConnectionStatus).toBe("connected");
  });

  it("does not refetch when the headers change while connected", async () => {
    fetchMock.mockImplementation(async () => info());
    const { core } = connect();
    await settle();
    core.setHeaders({ Authorization: "new" });
    await settle();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("drops the pending retry when the runtime URL changes or is cleared", async () => {
    fetchMock.mockImplementation((url: string) =>
      url.startsWith(URL_A) ? offline() : Promise.resolve(info()),
    );
    const { core } = connect();
    await settle();
    core.setRuntimeUrl(URL_B);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
      `${URL_A}/info`,
      `${URL_B}/info`,
    ]);

    core.setRuntimeUrl(URL_A);
    await settle();
    core.setRuntimeUrl(undefined);
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(core.runtimeConnectionStatus).toBe("disconnected");
  });

  it.each(["answers", "fails"])(
    "ignores a request for an older URL that %s late",
    async (how) => {
      let finishA!: () => void;
      fetchMock.mockImplementation((url: string) =>
        url.startsWith(URL_A)
          ? new Promise((resolve, reject) => {
              finishA = () =>
                how === "answers" ? resolve(info("a")) : reject(new Error("a"));
            })
          : Promise.resolve(info("b")),
      );
      const { core, errors } = connect();
      await settle();
      core.setRuntimeUrl(URL_B);
      await settle();
      finishA();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(Object.keys(core.agents)).toEqual(["b"]);
      expect(core.runtimeConnectionStatus).toBe("connected");
      expect(errors).toEqual([]);
      expect(fetchMock).toHaveBeenCalledTimes(2);
    },
  );

  it("announces the new status after every reconnect", async () => {
    fetchMock.mockImplementation(async () => info());
    const { core, statuses } = connect();
    await settle();
    core.setRuntimeUrl(URL_B);
    await settle();
    expect(statuses).toEqual([
      "connecting",
      "connected",
      "connecting",
      "connected",
    ]);
  });

  it("stops retrying after dispose, until it is asked to connect again", async () => {
    fetchMock.mockImplementation(offline);
    const { core } = connect();
    await settle();
    core.dispose();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // What a React effect does when it runs again after its cleanup.
    core.setRuntimeUrl(URL_A);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("does not start retrying when a request fails after dispose", async () => {
    let fail!: () => void;
    fetchMock.mockImplementation(
      () => new Promise((_, reject) => (fail = () => reject(new Error("x")))),
    );
    const { core } = connect();
    await settle();
    core.dispose();
    fail();
    await vi.advanceTimersByTimeAsync(120_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  describe("retryRuntimeConnection", () => {
    it("fetches at once and starts the backoff over", async () => {
      fetchMock.mockImplementation(offline);
      const { core, statuses } = connect();
      await vi.advanceTimersByTimeAsync(7_000);
      expect(fetchMock).toHaveBeenCalledTimes(4);

      await core.retryRuntimeConnection();
      expect(fetchMock).toHaveBeenCalledTimes(5);
      expect(statuses.slice(-2)).toEqual(["connecting", "error"]);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(fetchMock).toHaveBeenCalledTimes(6);

      fetchMock.mockImplementation(async () => info());
      await core.retryRuntimeConnection();
      expect(core.runtimeConnectionStatus).toBe("connected");
    });

    it("recovers from an error that is not retried automatically", async () => {
      fetchMock.mockImplementationOnce(async () => failure(401));
      fetchMock.mockImplementation(async () => info());
      const { core } = connect();
      await settle();
      await core.retryRuntimeConnection();
      expect(core.runtimeConnectionStatus).toBe("connected");
    });

    it("does nothing without a URL, while connecting or when connected", async () => {
      const idle = connect({ runtimeUrl: undefined }).core;
      await idle.retryRuntimeConnection();
      expect(fetchMock).not.toHaveBeenCalled();

      let answer!: (response: Response) => void;
      fetchMock.mockImplementation(
        () => new Promise((resolve) => (answer = resolve)),
      );
      const { core } = connect();
      await settle();
      await core.retryRuntimeConnection();
      answer(info());
      await settle();
      await core.retryRuntimeConnection();
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });

    it("joins a connection attempt that is about to start", async () => {
      fetchMock.mockImplementation(async () => info());
      const { core } = connect();
      await core.retryRuntimeConnection();
      expect(core.runtimeConnectionStatus).toBe("connected");
      expect(fetchMock).toHaveBeenCalledTimes(1);
    });
  });
});
