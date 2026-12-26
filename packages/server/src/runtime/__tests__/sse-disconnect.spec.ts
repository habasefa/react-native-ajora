import express, { type Response as ExpressResponse } from "express";
import type { Server } from "node:http";
import { get, IncomingMessage, ServerResponse } from "node:http";
import { type AddressInfo, Socket } from "node:net";
import { Observable } from "rxjs";
import { afterEach, describe, expect, it, vi } from "vitest";

import { sendFetchResponse } from "../express-bridge";
import { observableToSseResponse } from "../sse-response";

describe("SSE response disconnects", () => {
  let server: Server | undefined;

  afterEach(async () => {
    vi.useRealTimers();
    if (server) {
      server.closeAllConnections();
      await new Promise<void>((resolve) => server!.close(() => resolve()));
      server = undefined;
    }
  });

  async function serve(response: Response) {
    const app = express();
    let resolveResult: (error: unknown) => void;
    const result = new Promise<unknown>((resolve) => {
      resolveResult = resolve;
    });
    app.get("/", (_req, res) => {
      void sendFetchResponse(res, response).then(
        () => resolveResult(undefined),
        (error) => resolveResult(error),
      );
    });
    server = app.listen(0, "127.0.0.1");
    await new Promise<void>((resolve, reject) => {
      server!.once("listening", resolve);
      server!.once("error", reject);
    });
    const { port } = server.address() as AddressInfo;
    return { url: `http://127.0.0.1:${port}/`, result };
  }

  it("delivers a completed response normally", async () => {
    const { url, result } = await serve(new Response("data: complete\n\n"));
    const response = await fetch(url);
    expect(await response.text()).toBe("data: complete\n\n");
    expect(await result).toBeUndefined();
  });

  it("cancels the body without forwarding an exception when the client leaves", async () => {
    const cancelled = vi.fn();
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(new TextEncoder().encode("data: started\n\n"));
      },
      cancel: cancelled,
    });
    const { url, result } = await serve(new Response(body));
    await new Promise<void>((resolve, reject) => {
      get(url, (response) => {
        response.once("data", () => {
          response.destroy();
          resolve();
        });
        response.on("error", reject);
      }).on("error", reject);
    });
    expect(await result).toBeUndefined();
    expect(cancelled).toHaveBeenCalledOnce();
  });

  it("cancels the body when the client left before the answer started", async () => {
    const cancel = vi.fn();
    const body = new ReadableStream({ cancel });
    const res = new ServerResponse(new IncomingMessage(new Socket()));
    res.destroy();

    await sendFetchResponse(res as ExpressResponse, new Response(body));

    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([undefined, "ERR_STREAM_PREMATURE_CLOSE", "ECONNRESET", "EPIPE"])(
    "preserves source errors even when pipeline destroys the response (%s)",
    async (code) => {
      let fail: (reason: Error) => void;
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode("data: started\n\n"));
          fail = (reason) => controller.error(reason);
        },
      });
      const upstreamError = Object.assign(new Error("provider stream failed"), {
        code,
      });
      const { url, result } = await serve(new Response(body));
      const response = await fetch(url);
      const reader = response.body!.getReader();
      await reader.read();
      fail!(upstreamError);
      expect(await result).toBe(upstreamError);
      await expect(reader.read()).rejects.toThrow();
    },
  );

  it("releases the SSE subscription and heartbeat when its body is cancelled", async () => {
    vi.useFakeTimers();
    const unsubscribe = vi.fn();
    const signal = new AbortController().signal;
    const response = observableToSseResponse(
      new Observable(() => unsubscribe),
      signal,
    );
    expect(vi.getTimerCount()).toBe(1);
    await response.body!.cancel();
    await Promise.resolve();
    expect(signal.aborted).toBe(false);
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("releases the SSE subscription on explicit abort", async () => {
    vi.useFakeTimers();
    const unsubscribe = vi.fn();
    const controller = new AbortController();
    const response = observableToSseResponse(
      new Observable(() => unsubscribe),
      controller.signal,
    );
    controller.abort();
    expect(unsubscribe).toHaveBeenCalledOnce();
    expect(vi.getTimerCount()).toBe(0);
    await response.body!.cancel();
  });
});
