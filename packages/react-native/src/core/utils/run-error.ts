import type { RunErrorEvent } from "../../ag-ui";
import { AjoraError } from "../../shared";

/**
 * Codes that a server passes on from its model provider. They are about the
 * server's own key and setup, so asking the user to sign in would be wrong.
 */
const PROVIDER_SETUP_CODES = new Set([
  "authentication_error",
  "invalid_api_key",
  "model_not_found",
  "not_found_error",
  "permission_error",
]);

/**
 * The failure that a RUN_ERROR event reports.
 *
 * AG-UI drops fields of the event that it does not know, so a server puts
 * anything extra in `rawEvent`: `userMessage` for a text that may be shown to
 * the user, and `retryAfterMs`.
 */
export function toRunError(event?: RunErrorEvent): AjoraError {
  const raw = event?.rawEvent;
  const source =
    raw instanceof Error
      ? raw
      : raw?.error instanceof Error
        ? raw.error
        : undefined;
  if (AjoraError.is(source)) return source;

  const code =
    event?.code ?? (source as { code?: string } | undefined)?.code;
  const error = AjoraError.from(
    {
      name: source?.name,
      message:
        source?.message ??
        (typeof raw?.error === "string"
          ? raw.error
          : (event?.message ?? "The agent ended its run with an error")),
      code,
      payload: source ? undefined : raw,
    },
    {
      fallback: "agent",
      cause: source ?? event,
      ...(typeof raw?.retryAfterMs === "number"
        ? { retryAfterMs: raw.retryAfterMs }
        : {}),
    },
  );

  // The server could not reach something; the user's connection is fine.
  const isServerSide =
    !source &&
    (error.kind === "network" ||
      (code && PROVIDER_SETUP_CODES.has(code.toLowerCase())));
  return isServerSide ? AjoraError.from(error, { kind: "server" }) : error;
}
