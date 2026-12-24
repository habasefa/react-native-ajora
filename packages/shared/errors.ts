/**
 * What went wrong, in terms an app can act on. Transport details (a status, a
 * provider's code, a thrown class) are mapped to one of these once, where they
 * enter the library, so nothing above has to look at them again.
 */
export type AjoraErrorKind =
  /** The server could not be reached. */
  | "network"
  /** The server did not answer in time. */
  | "timeout"
  /** The connection broke while an answer was arriving; it may be incomplete. */
  | "interrupted"
  /** Not signed in, or the session has expired. */
  | "unauthorized"
  /** Signed in, but not allowed. */
  | "forbidden"
  | "not_found"
  | "rate_limit"
  /** The request, a file or the conversation exceeds a limit. */
  | "too_large"
  /** The server refused the request as it is. */
  | "invalid_request"
  /** The server or the model is temporarily out of capacity. */
  | "overloaded"
  | "server"
  /** The agent ended its run with an error. */
  | "agent"
  /** The server answered with something that is not valid AG-UI. */
  | "protocol"
  /** The library is set up incorrectly. */
  | "configuration"
  /** Stopped on purpose. Never shown to the user. */
  | "aborted"
  | "unknown";

export interface AjoraErrorOptions {
  kind?: AjoraErrorKind;
  /** The server's own code, e.g. `"overloaded_error"`. */
  code?: string;
  /** HTTP status, when there was a response. */
  status?: number;
  /** How long the server asked to wait before the next attempt. */
  retryAfterMs?: number;
  /** Overrides what follows from `kind`. */
  isRetryable?: boolean;
  /** The server's id for the request, to find it in its logs. */
  requestId?: string;
  /** Text that the server wrote for the user, and the UI may show as it is. */
  userMessage?: string;
  /** Anything else that helps to debug, e.g. the response body. */
  details?: unknown;
  cause?: unknown;
}

/** Shared by every copy of this package in a bundle, unlike `instanceof`. */
const BRAND = Symbol.for("react-native-ajora.error");

const RETRYABLE_KINDS: ReadonlySet<AjoraErrorKind> = new Set([
  "network",
  "timeout",
  "interrupted",
  "rate_limit",
  "overloaded",
  "server",
]);

/**
 * Every failure that Ajora reports.
 *
 * `message` is for developers: it can hold a server's internals and must not be
 * shown to users. Choose what they see by `kind`, or show `userMessage`.
 */
export class AjoraError extends Error {
  readonly kind: AjoraErrorKind;
  readonly code?: string;
  readonly status?: number;
  readonly retryAfterMs?: number;
  /** Whether the same request can succeed later without any change. */
  readonly isRetryable: boolean;
  readonly requestId?: string;
  readonly userMessage?: string;
  readonly details?: unknown;
  readonly cause?: unknown;

  constructor(message: string, options: AjoraErrorOptions = {}) {
    super(message);
    this.name = "AjoraError";
    this.kind = options.kind ?? "unknown";
    this.code = options.code;
    this.status = options.status;
    this.retryAfterMs = options.retryAfterMs;
    this.isRetryable = options.isRetryable ?? RETRYABLE_KINDS.has(this.kind);
    this.requestId = options.requestId;
    this.userMessage = options.userMessage;
    this.details = options.details;
    this.cause = options.cause;
    // The place that failed, not the place that wrapped it.
    if (options.cause instanceof Error && options.cause.stack) {
      this.stack = options.cause.stack;
    }
    Object.defineProperty(this, BRAND, { value: true });
  }

  static is(value: unknown): value is AjoraError {
    return (
      typeof value === "object" &&
      value !== null &&
      (value as Record<symbol, unknown>)[BRAND] === true
    );
  }

  /**
   * Turn anything that was thrown into an `AjoraError`. `overrides` win over
   * what the value itself says; `fallback` is used when it says nothing.
   */
  static from(
    value: unknown,
    {
      fallback = "unknown",
      ...overrides
    }: AjoraErrorOptions & { fallback?: AjoraErrorKind } = {},
  ): AjoraError {
    if (AjoraError.is(value)) {
      if (Object.keys(overrides).length === 0) return value;
      const { kind, code, status, retryAfterMs, requestId, userMessage } =
        value;
      return new AjoraError(value.message, {
        kind,
        code,
        status,
        retryAfterMs,
        requestId,
        userMessage,
        details: value.details,
        cause: value.cause ?? value,
        ...overrides,
      });
    }

    const source = asRecord(value);
    const message =
      value instanceof Error || typeof source?.message === "string"
        ? String((value as Error).message)
        : typeof value === "string"
          ? value
          : safeStringify(value);
    const status = asStatus(source?.status);
    const body = readErrorBody(source?.payload);
    const code = asCode(source?.code) ?? body.code;

    return new AjoraError(message || "Unknown error", {
      kind:
        kindFromName(source?.name) ??
        kindFromCode(code) ??
        (status !== undefined ? kindFromStatus(status) : undefined) ??
        kindFromMessage(message) ??
        fallback,
      code,
      status,
      requestId: body.requestId,
      userMessage: body.userMessage,
      details: source?.payload,
      cause: value,
      ...overrides,
    });
  }

  /** The error for an HTTP response that is not `ok`. */
  static fromResponse(
    response: { status: number; headers?: Pick<Headers, "get"> },
    bodyText = "",
  ): AjoraError {
    const { status, headers } = response;
    const payload = parseJson(bodyText);
    const body = readErrorBody(payload);
    const kind = kindFromCode(body.code) ?? kindFromStatus(status);
    const shouldRetry = headers?.get("x-should-retry");
    const isJsonOrText = !/^\s*</.test(bodyText);

    return new AjoraError(
      body.message ??
        `HTTP ${status}` +
          (bodyText && isJsonOrText ? `: ${bodyText.slice(0, 300)}` : ""),
      {
        kind,
        code: body.code,
        status,
        retryAfterMs: parseRetryAfter(headers),
        isRetryable:
          shouldRetry === "true"
            ? true
            : shouldRetry === "false"
              ? false
              : undefined,
        requestId:
          headers?.get("request-id") ??
          headers?.get("x-request-id") ??
          body.requestId,
        userMessage: body.userMessage,
        details: payload ?? (bodyText || undefined),
      },
    );
  }
}

/** `AjoraError.fromResponse` with the response's body read for it. */
export async function readResponseError(
  response: Pick<Response, "status" | "headers" | "text">,
): Promise<AjoraError> {
  let bodyText = "";
  try {
    bodyText = await response.text();
  } catch {
    // The status alone still says what kind of failure it is.
  }
  return AjoraError.fromResponse(response, bodyText);
}

/** Milliseconds to wait according to `retry-after-ms` or `Retry-After`. */
function parseRetryAfter(
  headers?: Pick<Headers, "get">,
): number | undefined {
  const ms = headers?.get("retry-after-ms");
  if (ms && Number(ms) >= 0) return Number(ms);

  const value = headers?.get("retry-after");
  if (!value) return undefined;
  if (Number(value) >= 0) return Number(value) * 1000;
  const date = Date.parse(value);
  return Number.isNaN(date) ? undefined : Math.max(0, date - Date.now());
}

function kindFromStatus(status: number): AjoraErrorKind | undefined {
  switch (status) {
    case 401:
      return "unauthorized";
    case 402:
    case 403:
      return "forbidden";
    case 404:
    case 410:
      return "not_found";
    case 408:
    case 425:
    case 504:
      return "timeout";
    case 413:
      return "too_large";
    case 429:
      return "rate_limit";
    case 503:
    case 529:
      return "overloaded";
  }
  if (status >= 500) return "server";
  return status >= 400 ? "invalid_request" : undefined;
}

/**
 * Codes that model providers and agent servers send. AG-UI leaves the code of
 * a RUN_ERROR open, and most servers pass on their provider's.
 */
const KIND_BY_CODE: Readonly<Record<string, AjoraErrorKind>> = {
  abort_error: "aborted",
  aborted: "aborted",
  canceled: "aborted",
  cancelled: "aborted",

  authentication_error: "unauthorized",
  invalid_token: "unauthorized",
  token_expired: "unauthorized",
  unauthenticated: "unauthorized",
  unauthorized: "unauthorized",

  forbidden: "forbidden",
  permission_denied: "forbidden",
  permission_error: "forbidden",

  not_found: "not_found",
  not_found_error: "not_found",

  rate_limit: "rate_limit",
  rate_limit_error: "rate_limit",
  rate_limit_exceeded: "rate_limit",
  rate_limited: "rate_limit",
  resource_exhausted: "rate_limit",
  too_many_requests: "rate_limit",

  context_length_exceeded: "too_large",
  payload_too_large: "too_large",
  request_too_large: "too_large",

  bad_request: "invalid_request",
  invalid_argument: "invalid_request",
  invalid_request: "invalid_request",
  invalid_request_error: "invalid_request",
  validation_error: "invalid_request",

  overloaded: "overloaded",
  overloaded_error: "overloaded",
  service_unavailable: "overloaded",
  unavailable: "overloaded",

  deadline_exceeded: "timeout",
  gateway_timeout: "timeout",
  timeout: "timeout",
  timeout_error: "timeout",

  // The operator's account with the model provider, not the user's.
  api_error: "server",
  billing_error: "server",
  insufficient_quota: "server",
  internal: "server",
  internal_error: "server",
  internal_server_error: "server",
  server_error: "server",

  econnaborted: "network",
  econnrefused: "network",
  econnreset: "network",
  enotfound: "network",
  etimedout: "timeout",
  network_error: "network",
};

function kindFromCode(code?: string): AjoraErrorKind | undefined {
  if (!code) return undefined;
  const status = asStatus(Number(code));
  if (status !== undefined) return kindFromStatus(status);
  const normalized = code
    .replace(/([a-z])([A-Z])/g, "$1_$2")
    .replace(/[\s.-]+/g, "_")
    .toLowerCase();
  return Object.prototype.hasOwnProperty.call(KIND_BY_CODE, normalized)
    ? KIND_BY_CODE[normalized]
    : undefined;
}

function kindFromName(name: unknown): AjoraErrorKind | undefined {
  switch (name) {
    case "AbortError":
      return "aborted";
    case "TimeoutError":
      return "timeout";
    case "AGUIError":
    case "SyntaxError":
    case "ZodError":
      return "protocol";
    default:
      return undefined;
  }
}

/**
 * Fetch implementations have no error codes, only the platform's text. These
 * are the ones of iOS, Android, Node and the browsers.
 */
const TIMEOUT_MESSAGE = /\b(timed out|timeout)\b/i;
const NETWORK_MESSAGE =
  /network request failed|failed to fetch|fetch failed|load failed|network ?error|network connection was lost|internet connection appears to be offline|could not connect to the server|hostname could not be found|unable to resolve host|failed to connect|connection (reset|refused|closed|abort)|unexpected end of stream|socket (closed|hang up)|ECONNREFUSED|ECONNRESET|ENOTFOUND/i;

function kindFromMessage(message: string): AjoraErrorKind | undefined {
  if (NETWORK_MESSAGE.test(message)) return "network";
  if (TIMEOUT_MESSAGE.test(message)) return "timeout";
  return undefined;
}

interface ErrorBody {
  message?: string;
  code?: string;
  requestId?: string;
  userMessage?: string;
}

/**
 * Read the common shapes of a JSON error: `{ message }`, `{ error: "…" }`,
 * `{ detail: "…" }` and `{ error: { type, code, message } }`.
 */
function readErrorBody(payload: unknown): ErrorBody {
  const outer = asRecord(payload);
  if (!outer) return {};
  const inner = asRecord(outer.error) ?? {};
  const text = (...values: unknown[]) =>
    values.find((v): v is string => typeof v === "string" && v !== "");
  return {
    message: text(inner.message, outer.message, outer.error, outer.detail),
    code: [inner.code, inner.type, outer.code].map(asCode).find(Boolean),
    requestId: text(outer.request_id, outer.requestId),
    userMessage: text(inner.userMessage, outer.userMessage),
  };
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : undefined;
}

function asCode(value: unknown): string | undefined {
  return typeof value === "string" || typeof value === "number"
    ? String(value) || undefined
    : undefined;
}

function asStatus(value: unknown): number | undefined {
  return typeof value === "number" && value >= 100 && value < 600
    ? value
    : undefined;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function safeStringify(value: unknown): string {
  try {
    return JSON.stringify(value) ?? String(value);
  } catch {
    return String(value);
  }
}
