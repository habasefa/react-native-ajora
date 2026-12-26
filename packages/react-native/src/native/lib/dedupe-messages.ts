import type { Message } from "@ag-ui/core";

/**
 * A message arrives as two with the same id when a tool result comes between
 * its parts. The later one has only the tool calls that followed: text that
 * was sent before them, or is still being added, is in the earlier one.
 */
function joinParts(earlier: Message, latest: Message): Message {
  if (earlier.role !== "assistant" || latest.role !== "assistant") {
    return latest;
  }
  const latestCalls = latest.toolCalls ?? [];
  const missingCalls = (earlier.toolCalls ?? []).filter(
    ({ id }) => !latestCalls.some((call) => call.id === id),
  );
  const content = latest.content || earlier.content;
  if (missingCalls.length === 0 && content === latest.content) return latest;
  return {
    ...latest,
    content,
    ...(missingCalls.length > 0
      ? { toolCalls: [...missingCalls, ...latestCalls] }
      : {}),
  };
}

/**
 * Join messages with the same id, preferring the most recent one. FlashList
 * requires unique keys.
 */
export function dedupeMessagesById(messages: Message[]): Message[] {
  const seen = new Map<string, Message>();
  for (const message of messages) {
    const earlier = seen.get(message.id);
    seen.set(message.id, earlier ? joinParts(earlier, message) : message);
  }
  return Array.from(seen.values());
}
