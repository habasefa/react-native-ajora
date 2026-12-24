import type { RunErrorEvent } from "@ag-ui/core";

/** The failure that a RUN_ERROR event reports, with the event's code on it. */
export function toRunError(event?: RunErrorEvent): Error & { code?: string } {
  const raw = event?.rawEvent;
  const error: Error & { code?: string } =
    raw instanceof Error
      ? raw
      : raw?.error instanceof Error
        ? raw.error
        : new Error(
            typeof raw?.error === "string"
              ? raw.error
              : (event?.message ?? "Agent run error"),
          );
  if (event?.code && !error.code) {
    error.code = event.code;
  }
  return error;
}
