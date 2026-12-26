import type { Message } from "../../ag-ui";

/**
 * The newest page of a thread's history together with the messages that a chat
 * has already. Pages that were loaded earlier are older, so they stay first;
 * messages that the server does not have yet, such as a question that was just
 * typed, stay last.
 */
export function mergeHistory(
  existing: readonly Message[],
  page: readonly Message[],
): Message[] {
  const serverIds = new Set(page.map(({ id }) => id));
  const isLocal = existing.map((message, index) => {
    // Reasoning goes with the answer after it, whatever its own id.
    const owner =
      message.role === "reasoning"
        ? existing.slice(index).find(({ role }) => role !== "reasoning")
        : message;
    return !serverIds.has((owner ?? message).id);
  });
  const firstShared = Math.max(0, isLocal.indexOf(false));
  return [
    ...existing.slice(0, firstShared),
    ...page,
    ...existing.filter((_, index) => index >= firstShared && isLocal[index]),
  ];
}
