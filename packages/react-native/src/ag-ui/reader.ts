import {
  EventType,
  type BaseEvent,
  type MessagesSnapshotEvent,
} from "@ag-ui/client";
import { randomUUID } from "../shared";
import { readMessages } from "./messages";

/**
 * Prepares a server's events for AG-UI's client. One per response.
 *
 * - Servers from before AG-UI 1.0 send reasoning as THINKING_* events, without
 *   ids. The client reads those too, but logs a warning for every token.
 * - Reasoning messages have no times of their own, so they get the ones their
 *   events arrived at, in `metadata`.
 */
export function eventReader(): (event: BaseEvent) => BaseEvent[] {
  let spanId: string | undefined;
  let messageId: string | undefined;
  let title: string | undefined;

  const open = (event: BaseEvent) => {
    messageId = randomUUID();
    return timed({
      ...event,
      type: EventType.REASONING_MESSAGE_START,
      messageId,
      role: "reasoning",
      ...(title ? { metadata: { title } } : {}),
    });
  };
  const close = (event: BaseEvent) => {
    const end = { ...event, type: EventType.REASONING_MESSAGE_END, messageId };
    messageId = undefined;
    return timed(end);
  };

  return (event) => {
    switch (event.type as string) {
      case "THINKING_START": {
        const { title: given, ...rest } = event;
        title = typeof given === "string" ? given : undefined;
        spanId = randomUUID();
        const type = EventType.REASONING_START;
        return [{ ...rest, type, messageId: spanId }];
      }
      case "THINKING_TEXT_MESSAGE_START":
        return [open(event)];
      case "THINKING_TEXT_MESSAGE_CONTENT": {
        const { delta, ...rest } = event;
        const start = messageId ? [] : [open(rest)];
        const type = EventType.REASONING_MESSAGE_CONTENT;
        return [...start, { ...event, type, messageId }];
      }
      case "THINKING_TEXT_MESSAGE_END":
        return messageId ? [close(event)] : [];
      case "THINKING_END": {
        const end = messageId ? [close(event)] : [];
        if (!spanId) return end;
        const type = EventType.REASONING_END;
        return [...end, { ...event, type, messageId: spanId }];
      }
      case EventType.MESSAGES_SNAPSHOT: {
        const { messages } = event as MessagesSnapshotEvent;
        return [{ ...event, messages: readMessages(messages) }];
      }
      default:
        return [timed(event)];
    }
  };
}

function timed(event: BaseEvent): BaseEvent {
  const name =
    event.type === EventType.REASONING_MESSAGE_START
      ? "startedAt"
      : event.type === EventType.REASONING_MESSAGE_END
        ? "endedAt"
        : undefined;
  if (!name) return event;
  // The server's own time is right also when it sends the answer again.
  const at = event.timestamp ?? Date.now();
  return { ...event, metadata: { [name]: at, ...event.metadata } };
}
