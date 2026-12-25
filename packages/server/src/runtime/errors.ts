/** Codes a client can act on. */
export type ErrorCode =
  | "AGENT_NOT_FOUND"
  | "UNAUTHORIZED"
  | "FORBIDDEN"
  | "INVALID_REQUEST"
  | "NOT_FOUND"
  | "THREAD_NOT_FOUND"
  | "METHOD_NOT_ALLOWED"
  | "UNSUPPORTED_MEDIA_TYPE"
  | "THREAD_ALREADY_RUNNING"
  | "INTERRUPT_NOT_OPEN"
  | "REQUEST_TOO_LARGE"
  | "INVALID_IMAGE"
  | "UNAVAILABLE"
  | "INTERNAL_ERROR";

/** An error whose message is meant for the caller. */
export class RequestError extends Error {
  constructor(
    readonly status: number,
    readonly code: ErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "RequestError";
  }
}

export const forbidden = () =>
  new RequestError(403, "FORBIDDEN", "This chat belongs to another user.");

/** The same for a missing chat and someone else's: ids cannot be probed. */
export const threadNotFound = () =>
  new RequestError(404, "THREAD_NOT_FOUND", "This chat does not exist.");

export const alreadyRunning = () =>
  new RequestError(
    409,
    "THREAD_ALREADY_RUNNING",
    "This chat is already being answered.",
  );

export const invalid = (message: string) =>
  new RequestError(400, "INVALID_REQUEST", message);

export function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

/** Any other error is logged here and hidden from the caller. */
export function toErrorResponse(error: unknown): Response {
  if (error instanceof RequestError) {
    const { status, code, message } = error;
    return jsonResponse({ error: code, code, message }, status);
  }
  console.error("[ajora] Request failed:", error);
  const code: ErrorCode = "INTERNAL_ERROR";
  return jsonResponse(
    { error: code, code, message: "Something went wrong on the server." },
    500,
  );
}
