import {
  EventType,
  type BaseEvent,
  type Interrupt,
  type RunAgentInput,
} from "@ag-ui/client";
import { RequestError } from "../runtime/errors";

/** What a run waits for, when it ended to ask the user something. */
export function interruptsOf(event: BaseEvent | undefined): Interrupt[] {
  if (event?.type !== EventType.RUN_FINISHED) return [];
  const { outcome } = event as {
    outcome?: { type?: string; interrupts?: Interrupt[] };
  };
  return outcome?.type === "interrupt" ? (outcome.interrupts ?? []) : [];
}

/** The user wants none of it, so the agent may have nothing left to say. */
export const isCancelled = (resume: RunAgentInput["resume"] = []): boolean =>
  resume.length > 0 && resume.every(({ status }) => status === "cancelled");

/**
 * Refuses answers to anything but what the chat's last run asked. The ids come
 * from the client, so without this a user could answer for someone else, or
 * approve the same thing twice.
 */
export function assertOpenInterrupts(
  resume: RunAgentInput["resume"],
  open: Interrupt[],
  now = Date.now(),
): void {
  for (const { interruptId } of resume ?? []) {
    const interrupt = open.find(({ id }) => id === interruptId);
    const { expiresAt } = interrupt ?? {};
    if (!interrupt || (expiresAt && Date.parse(expiresAt) <= now)) {
      throw new RequestError(
        409,
        "INTERRUPT_NOT_OPEN",
        "This question was already answered or is no longer open.",
      );
    }
  }
}
