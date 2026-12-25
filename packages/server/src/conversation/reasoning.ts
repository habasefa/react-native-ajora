import { EventType, randomUUID, type BaseEvent } from "@ag-ui/client";

/** What AG-UI called reasoning before 1.0. Older clients know only these. */
const THINKING_TYPES: Record<string, string> = {
  [EventType.REASONING_START]: "THINKING_START",
  [EventType.REASONING_MESSAGE_START]: "THINKING_TEXT_MESSAGE_START",
  [EventType.REASONING_MESSAGE_CONTENT]: "THINKING_TEXT_MESSAGE_CONTENT",
  [EventType.REASONING_MESSAGE_END]: "THINKING_TEXT_MESSAGE_END",
  [EventType.REASONING_END]: "THINKING_END",
};
const REASONING_TYPES = new Map(
  Object.entries(THINKING_TYPES).map(([now, before]) => [before, now]),
);

/** Encrypted reasoning is of use only to the provider that wrote it. */
const SHOWN_TYPES: ReadonlySet<string> = new Set(
  Object.values(EventType).filter(
    (type) => type !== EventType.REASONING_ENCRYPTED_VALUE,
  ),
);

/**
 * Brings what an agent says, or said in an older chat, to one form, with
 * reasoning as REASONING_* events. Null for events that no client could show.
 * One per run: older events carry no ids.
 */
export function agentEventReader(): (event: BaseEvent) => BaseEvent | null {
  let spanId = "";
  let messageId = "";
  return (event) => {
    const type = REASONING_TYPES.get(event.type) as EventType | undefined;
    switch (type) {
      case EventType.REASONING_START:
        spanId = randomUUID();
        return { ...event, type, messageId: spanId };
      case EventType.REASONING_MESSAGE_START:
        messageId = randomUUID();
        return { ...event, type, messageId, role: "reasoning" };
      case EventType.REASONING_END:
        return { ...event, type, messageId: spanId };
      case undefined:
        break;
      default:
        messageId ||= randomUUID();
        return { ...event, type, messageId };
    }
    return SHOWN_TYPES.has(event.type) ? event : null;
  };
}

/** For clients before AG-UI 1.0, which fail on an event they do not know. */
export function toThinkingEvent(event: BaseEvent): BaseEvent {
  const type = THINKING_TYPES[event.type] as EventType | undefined;
  if (!type) return event;
  const { messageId: _id, role: _role, ...rest } = event;
  return { ...rest, type };
}
