import type { AjoraError, AjoraErrorKind } from "../../shared";
import type { AjoraChatLabels } from "../providers/AjoraChatConfigurationProvider";

/** What the chat shows for an error. */
export interface AjoraErrorDescription {
  /** Heading. Only shown where the error takes the place of the chat. */
  title?: string;
  /** One or two sentences: what happened, and what the user can do. */
  message?: string;
  /** Replaces the "Try again" button, e.g. with "Sign in" or "Upgrade". */
  action?: { label: string; onPress: () => void };
}

/** Return `undefined`, or leave fields out, to keep the default. */
export type DescribeError = (
  error: AjoraError,
) => AjoraErrorDescription | undefined;

const LABEL_BY_KIND: Record<AjoraErrorKind, keyof AjoraChatLabels> = {
  network: "errorNetwork",
  timeout: "errorTimeout",
  interrupted: "errorInterrupted",
  unauthorized: "errorUnauthorized",
  forbidden: "errorForbidden",
  not_found: "errorNotFound",
  rate_limit: "errorRateLimit",
  too_large: "errorTooLarge",
  invalid_request: "errorInvalidRequest",
  overloaded: "errorOverloaded",
  server: "errorGeneric",
  agent: "errorGeneric",
  protocol: "errorGeneric",
  configuration: "errorConfiguration",
  aborted: "errorGeneric",
  unknown: "errorGeneric",
};

/** The text for users. `error.message` is for developers and never part of it. */
export function getErrorText(error: AjoraError, labels: AjoraChatLabels): string {
  return error.userMessage ?? labels[LABEL_BY_KIND[error.kind]];
}

/** Doing the same again would fail the same way. */
const PERMANENT_KINDS: ReadonlySet<AjoraErrorKind> = new Set([
  "forbidden",
  "not_found",
  "too_large",
  "invalid_request",
  "configuration",
]);

export function canUserRetry(error: AjoraError): boolean {
  return !PERMANENT_KINDS.has(error.kind);
}

const TEMPORARY_KINDS: ReadonlySet<AjoraErrorKind> = new Set([
  "network",
  "timeout",
  "interrupted",
  "rate_limit",
  "overloaded",
]);

/** Expected to pass without anything being wrong, so it is not shown in red. */
export function isTemporary(error: AjoraError): boolean {
  return TEMPORARY_KINDS.has(error.kind);
}

/** `"45s"`, `"12 min"`, `"3 h"` */
export function formatWait(ms: number): string {
  const seconds = Math.ceil(ms / 1_000);
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60 ? `${minutes} min` : `${Math.ceil(minutes / 60)} h`;
}
