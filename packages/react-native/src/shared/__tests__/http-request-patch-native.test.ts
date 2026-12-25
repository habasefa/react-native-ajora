import Module from "node:module";
import { HttpAgent, runHttpRequest, transformHttpEventStream } from "@ag-ui/client";

/** The module looks for React Native and expo/fetch once, when it loads. */
async function loadPatch(expoFetch: (url: string, init: any) => Promise<any>) {
  vi.resetModules();
  vi.stubGlobal("navigator", { product: "ReactNative" });
  const load = (Module as any)._load;
  vi.spyOn(Module as any, "_load").mockImplementation((...args: any[]) =>
    args[0] === "expo/fetch" ? { fetch: expoFetch } : load(...args),
  );
  return (await import("../http-request-patch")).patchedRunHttpRequest;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("patchedRunHttpRequest in React Native", () => {
  // expo/fetch reports an abort as a plain Error, which AG-UI treats as a crash.
  it("ends a stopped stream without an error, as fetch does elsewhere", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    let fail!: (error: Error) => void;
    const patched = await loadPatch(async (_url, { signal }) => {
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(
            new TextEncoder().encode(
              'data: {"type":"RUN_STARTED","threadId":"t","runId":"r"}\n\n',
            ),
          );
          fail = (error) => controller.error(error);
        },
      });
      signal.addEventListener("abort", () => fail(new Error("canceled")));
      return new Response(body as any, {
        headers: { "content-type": "text/event-stream" },
      });
    });
    class Agent extends HttpAgent {
      run(input: any): any {
        return transformHttpEventStream(
          patched(this.url, this.requestInit(input), runHttpRequest as any) as any,
        );
      }
    }
    const agent = new Agent({ url: "https://runtime.example" });
    const started = new Promise<void>((resolve) =>
      agent.subscribe({ onRunStartedEvent: () => resolve() }),
    );
    const run = agent.runAgent({});
    await started;
    agent.abortRun();
    await expect(run).resolves.toBeDefined();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(logged).not.toHaveBeenCalled();
  });

  it("keeps the original error when nothing was stopped", async () => {
    const patched = await loadPatch(async () => {
      throw new Error("offline");
    });
    const error = await new Promise<Error>((resolve) =>
      patched(
        "https://runtime.example",
        { signal: new AbortController().signal },
        runHttpRequest as any,
      ).subscribe({ error: resolve }),
    );
    expect(error.message).toBe("offline");
  });
});
