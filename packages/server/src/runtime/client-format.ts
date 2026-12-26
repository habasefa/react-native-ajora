import {
  EventType,
  type BaseEvent,
  type Message,
  type RunAgentInput,
} from "@ag-ui/client";
import { isOfSubagent } from "../conversation/answer";
import {
  readOlderContent,
  toolResultText,
  toOlderContent,
} from "../conversation/content";
import type { ThinkingBlock } from "../conversation/event-to-message";
import { toThinkingEvent } from "../conversation/reasoning";

/** What a client is sent. In here and in storage, everything is AG-UI 1.x. */
export interface ClientFormat {
  /** Null for what the client does not know. */
  event: (event: BaseEvent) => BaseEvent | null;
  messages: (messages: Message[]) => Message[];
}

const PROTOCOL_VERSION = "1.0";

/** AG-UI clients name their version since 1.0; before that they sent none. */
export function clientFormat(protocolVersion: unknown): ClientFormat {
  const isModern =
    typeof protocolVersion === "string" && /^[1-9]\d*\./.test(protocolVersion);
  const messages = isModern ? toModernMessages : toOlderMessages;
  return {
    messages,
    event: (event) => {
      if (event.type === EventType.RUN_STARTED) {
        const input = event.input as RunAgentInput | undefined;
        return {
          ...event,
          ...(isModern ? { protocolVersion: PROTOCOL_VERSION } : {}),
          ...(input
            ? { input: { ...input, messages: messages(input.messages) } }
            : {}),
        };
      }
      if (event.type === EventType.MESSAGES_SNAPSHOT) {
        return { ...event, messages: messages(event.messages as Message[]) };
      }
      return isModern ? event : toOlderEvent(event);
    },
  };
}

function toOlderEvent(event: BaseEvent): BaseEvent | null {
  // The result of the tool call that started it says what it came to.
  if (isOfSubagent(event)) return null;
  if (event.type === EventType.TOOL_CALL_RESULT) {
    return { ...event, content: toolResultText(event.content) };
  }
  if (event.type === EventType.RUN_FINISHED) {
    const { outcome: _, ...finished } = event;
    return finished;
  }
  return toThinkingEvent(event);
}

type WithThinking = Message & { thinking?: ThinkingBlock };

const toOlderMessages = (messages: Message[]): Message[] =>
  messages.flatMap((message): Message[] => {
    if (isOfSubagent(message)) return [];
    if (message.role === "tool") {
      return [{ ...message, content: toolResultText(message.content) }];
    }
    const { thinking } = message as WithThinking;
    if (!thinking) return [toOlderContent(message)];
    const { messages: _, ...block } = thinking;
    return [{ ...message, thinking: block } as unknown as Message];
  });

const toModernMessages = (messages: Message[]): Message[] =>
  messages.flatMap((message): Message[] => {
    const { thinking, ...rest } = message as WithThinking;
    if (!thinking) return [message];
    const { subagentRunId } = message;
    const { text: _text, messages: parts, ...metadata } = thinking;
    const reasoning = parts.map(
      ({ id, text }): Message => ({
        id,
        role: "reasoning",
        content: text,
        // AG-UI has no fields for the times, or for the title in older chats.
        ...(Object.keys(metadata).length > 0 ? { metadata } : {}),
        ...(subagentRunId ? { subagentRunId } : {}),
      }),
    );
    return [...reasoning, rest as Message];
  });

const isObject = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Brings a run request of an older client to AG-UI 1.x before it is checked.
 * Anything malformed is left as it is, for the check to refuse.
 */
export function readClientInput(body: unknown): unknown {
  if (!isObject(body) || !Array.isArray(body.messages)) return body;
  const { forwardedProps, ...rest } = body;
  return {
    ...rest,
    ...(forwardedProps == null ? {} : { forwardedProps }),
    messages: body.messages.map((message: unknown) => {
      if (!isObject(message)) return message;
      // Older versions took any JSON here.
      return message.role === "tool" && !Array.isArray(message.content)
        ? { ...message, content: toolResultText(message.content) }
        : readOlderContent(message);
    }),
  };
}
