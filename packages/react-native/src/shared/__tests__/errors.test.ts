import { describe, expect, it } from "vitest";
import { AjoraError } from "../errors";

const response = (status: number, headers: Record<string, string> = {}) => ({
  status,
  headers: new Headers(headers),
});

describe("AjoraError.fromResponse", () => {
  it.each([
    [401, "unauthorized", false],
    [402, "forbidden", false],
    [403, "forbidden", false],
    [404, "not_found", false],
    [408, "timeout", true],
    [413, "too_large", false],
    [422, "invalid_request", false],
    [429, "rate_limit", true],
    [500, "server", true],
    [503, "overloaded", true],
    [504, "timeout", true],
    [529, "overloaded", true],
  ])("maps %i to %s", (status, kind, isRetryable) => {
    expect(AjoraError.fromResponse(response(status))).toMatchObject({
      kind,
      status,
      isRetryable,
    });
  });

  it("reads a provider-style body", () => {
    const error = AjoraError.fromResponse(
      response(500, { "request-id": "req_1" }),
      JSON.stringify({
        type: "error",
        error: { type: "overloaded_error", message: "Overloaded" },
      }),
    );
    expect(error).toMatchObject({
      kind: "overloaded",
      code: "overloaded_error",
      message: "Overloaded",
      requestId: "req_1",
      userMessage: undefined,
    });
  });

  it("takes a text for the user only from userMessage", () => {
    const body = { message: "quota row 7", userMessage: "Upgrade to continue." };
    expect(
      AjoraError.fromResponse(response(402), JSON.stringify(body)),
    ).toMatchObject({
      message: "quota row 7",
      userMessage: "Upgrade to continue.",
    });
  });

  it("keeps an HTML error page out of the message", () => {
    expect(
      AjoraError.fromResponse(response(502), "<html>nginx</html>").message,
    ).toBe("HTTP 502");
  });

  it("follows the server's retry headers", () => {
    const from = (headers: Record<string, string>) =>
      AjoraError.fromResponse(response(429, headers));
    expect(from({ "retry-after": "3" }).retryAfterMs).toBe(3_000);
    expect(from({ "retry-after-ms": "250" }).retryAfterMs).toBe(250);
    expect(
      from({ "retry-after": new Date(Date.now() + 60_000).toUTCString() })
        .retryAfterMs,
    ).toBeGreaterThan(50_000);
    expect(from({ "retry-after": "soon" }).retryAfterMs).toBeUndefined();
    expect(from({ "x-should-retry": "false" }).isRetryable).toBe(false);
  });
});

describe("AjoraError.from", () => {
  it("returns an AjoraError as it is, also from another copy of the package", () => {
    const error = new AjoraError("x", { kind: "server" });
    expect(AjoraError.from(error)).toBe(error);

    const foreign = Object.assign(new Error("x"), { kind: "server" });
    Object.defineProperty(foreign, Symbol.for("@ajora/react-native.error"), {
      value: true,
    });
    expect(AjoraError.is(foreign)).toBe(true);
  });

  it.each([
    "Network request failed",
    "Failed to fetch",
    "The Internet connection appears to be offline.",
    'Unable to resolve host "api.example.com"',
    "The network connection was lost.",
  ])("recognizes %s as a network failure", (message) => {
    expect(AjoraError.from(new TypeError(message)).kind).toBe("network");
  });

  it("recognizes timeouts, aborts and malformed answers", () => {
    expect(AjoraError.from(new Error("The request timed out.")).kind).toBe(
      "timeout",
    );
    const abort = Object.assign(new Error("x"), { name: "AbortError" });
    expect(AjoraError.from(abort).kind).toBe("aborted");
    expect(AjoraError.from(new SyntaxError("Unexpected token")).kind).toBe(
      "protocol",
    );
  });

  it("reads the status and body that AG-UI puts on its errors", () => {
    const error = Object.assign(new Error("HTTP 429: {}"), {
      status: 429,
      payload: { userMessage: "Daily limit reached." },
    });
    expect(AjoraError.from(error)).toMatchObject({
      kind: "rate_limit",
      status: 429,
      userMessage: "Daily limit reached.",
      cause: error,
    });
  });

  it("points to the place that failed", () => {
    const cause = new Error("boom");
    expect(AjoraError.from(cause).stack).toBe(cause.stack);
  });

  it.each([undefined, null, "text", 7, { a: 1 }])("accepts %j", (value) => {
    expect(AjoraError.from(value)).toBeInstanceOf(AjoraError);
  });

  it("keeps everything else when the kind is corrected", () => {
    const error = AjoraError.from(
      new AjoraError("x", { kind: "network", status: 500, userMessage: "u" }),
      { kind: "interrupted" },
    );
    expect(error).toMatchObject({
      kind: "interrupted",
      isRetryable: true,
      status: 500,
      userMessage: "u",
    });
  });
});
