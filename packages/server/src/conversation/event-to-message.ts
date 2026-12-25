import type {
  BaseEvent,
  Message,
  ToolCall,
  AssistantMessage,
  ToolMessage,
  TextMessageStartEvent,
  TextMessageContentEvent,
  ToolCallStartEvent,
  ToolCallArgsEvent,
  ToolCallResultEvent,
} from "@ag-ui/client";
import { EventType } from "@ag-ui/client";
import { agentEventReader } from "./reasoning";

/**
 * Persisted chain-of-thought block attached to an assistant message.
 *
 * Mirrors `react-native-ajora`'s `ThinkingBlock` so the client can render the
 * persisted bubble without any wire-format adapter. AG-UI's `AssistantMessage`
 * does not standardize this field, so we attach it as an augmented property.
 */
export interface ThinkingBlock {
  title?: string;
  text: string;
  startedAt?: number;
  endedAt?: number;
  /** The reasoning messages that `text` consists of. */
  messages: Array<{ id: string; text: string }>;
}

/**
 * Reconstruct messages (assistant + tool-result) from a run's stored event log.
 *
 * One run may hold several assistant messages, each with its own `messageId`,
 * and tool calls attached to them through `parentMessageId`.
 *
 * This walker groups events accordingly:
 *  - TEXT_MESSAGE_START creates (or opens) an assistant Message.
 *  - TEXT_MESSAGE_CONTENT appends to the matching message's `content`.
 *  - TOOL_CALL_START attaches a ToolCall to the assistant message identified
 *    by `parentMessageId` (falling back to the most recent assistant message).
 *  - TOOL_CALL_ARGS accumulates onto the active tool call.
 *  - TOOL_CALL_RESULT emits a separate tool-role Message.
 *  - Lifecycle / state / custom events are ignored.
 *
 * Empty "holder" messages (no content and no tool calls) are dropped at the end.
 */
export function eventsToAssistantMessages(events: BaseEvent[]): Message[] {
  // Subagents may speak at the same time, so each is read by itself.
  const speakers = new Map<string | undefined, BaseEvent[]>();
  for (const event of events) {
    const { subagentRunId } = event as { subagentRunId?: string };
    const own = speakers.get(subagentRunId);
    if (own) own.push(event);
    else speakers.set(subagentRunId, [event]);
  }
  if (speakers.size <= 1) return messagesOfSpeaker(events);
  const messages = [...speakers].flatMap(([subagentRunId, own]) =>
    messagesOfSpeaker(own).map((message) =>
      subagentRunId ? { ...message, subagentRunId } : message,
    ),
  );
  return inOrderOfAppearance(messages, events);
}

function inOrderOfAppearance(messages: Message[], events: BaseEvent[]) {
  const places = new Map<unknown, number>();
  events.forEach((event, place) => {
    const { messageId, parentMessageId, toolCallId } = event as {
      messageId?: string;
      parentMessageId?: string;
      toolCallId?: string;
    };
    const id = messageId ?? parentMessageId ?? `tool-parent-${toolCallId}`;
    if (!places.has(id)) places.set(id, place);
  });
  const placeOf = ({ id }: Message) => places.get(id) ?? events.length;
  return messages.sort((a, b) => placeOf(a) - placeOf(b));
}

function messagesOfSpeaker(events: BaseEvent[]): Message[] {
  const messages: Message[] = [];
  const assistantById = new Map<string, AssistantMessage>();
  const toolCallById = new Map<string, ToolCall>();
  let lastAssistantId: string | null = null;

  // Reasoning is collected and attached to the next assistant message, as
  // react-native-ajora does.
  let pendingThinking: ThinkingBlock | null = null;

  const ensureAssistant = (
    messageId: string,
    role: "assistant" = "assistant",
  ): AssistantMessage => {
    let msg = assistantById.get(messageId);
    if (!msg) {
      msg = {
        id: messageId,
        role,
        content: "",
      } as AssistantMessage;
      assistantById.set(messageId, msg);
      messages.push(msg);
    }
    lastAssistantId = messageId;
    return msg;
  };

  const flushThinkingTo = (msg: AssistantMessage) => {
    if (!pendingThinking || !pendingThinking.text) {
      pendingThinking = null;
      return;
    }
    // Don't clobber a thinking block that another path (e.g. a future
    // structured persistence layer) may have already attached.
    if (!(msg as AssistantMessage & { thinking?: ThinkingBlock }).thinking) {
      (msg as AssistantMessage & { thinking?: ThinkingBlock }).thinking =
        pendingThinking;
    }
    pendingThinking = null;
  };

  // Runs stored earlier hold older events.
  const read = agentEventReader();
  for (const stored of events) {
    const event = read(stored);
    if (!event) continue;
    switch (event.type) {
      case EventType.TEXT_MESSAGE_START: {
        const e = event as TextMessageStartEvent;
        // Only assistant-role text messages get reconstructed into the chat
        // history. User/system/developer messages live in `input.messages`.
        if (e.role && e.role !== "assistant") break;
        const msg = ensureAssistant(e.messageId);
        // Flush any pending chain-of-thought onto this newly-opened assistant
        // message. Thinking buffered before a non-assistant TEXT_MESSAGE_START
        // is intentionally preserved — it'll attach to the next assistant.
        flushThinkingTo(msg);
        break;
      }

      case EventType.TEXT_MESSAGE_CONTENT: {
        const e = event as TextMessageContentEvent;
        const msg = assistantById.get(e.messageId);
        if (msg) {
          msg.content = (msg.content ?? "") + (e.delta ?? "");
        }
        break;
      }

      case EventType.TEXT_MESSAGE_END:
        // No-op; the message stays open for any trailing tool calls to attach.
        break;

      case EventType.TOOL_CALL_START: {
        const e = event as ToolCallStartEvent;
        const parentId = e.parentMessageId ?? lastAssistantId;
        // If no parent assistant message was seen, synthesize one so the tool
        // call still has a home.
        const parent = parentId
          ? ensureAssistant(parentId)
          : ensureAssistant(`tool-parent-${e.toolCallId}`);

        const toolCall: ToolCall = {
          id: e.toolCallId,
          type: "function",
          function: {
            name: e.toolCallName,
            arguments: "",
          },
        };
        if (!parent.toolCalls) parent.toolCalls = [];
        parent.toolCalls.push(toolCall);
        toolCallById.set(e.toolCallId, toolCall);
        break;
      }

      case EventType.TOOL_CALL_ARGS: {
        const e = event as ToolCallArgsEvent;
        const tc = toolCallById.get(e.toolCallId);
        if (tc) {
          tc.function.arguments =
            (tc.function.arguments ?? "") + (e.delta ?? "");
        }
        break;
      }

      case EventType.TOOL_CALL_END:
        // No-op; accumulated args are already attached.
        break;

      case EventType.TOOL_CALL_RESULT: {
        const e = event as ToolCallResultEvent;
        const toolMsg: ToolMessage = {
          id: e.messageId,
          role: "tool",
          content: e.content,
          toolCallId: e.toolCallId,
        };
        messages.push(toolMsg);
        break;
      }

      case EventType.REASONING_START: {
        const { title } = event as { title?: string };
        // Several steps of reasoning before one answer are shown as one.
        pendingThinking ??= {
          text: "",
          messages: [],
          ...(event.timestamp ? { startedAt: event.timestamp } : {}),
        };
        if (title) pendingThinking.title = title;
        break;
      }

      case EventType.REASONING_MESSAGE_CONTENT: {
        const { messageId, delta } = event as BaseEvent & {
          messageId: string;
          delta?: string;
        };
        // Some providers send content without a start.
        pendingThinking ??= { text: "", messages: [] };
        pendingThinking.text += delta ?? "";
        const parts = pendingThinking.messages;
        let part = parts.find(({ id }) => id === messageId);
        if (!part) parts.push((part = { id: messageId, text: "" }));
        part.text += delta ?? "";
        break;
      }

      case EventType.REASONING_END:
        if (pendingThinking && event.timestamp) {
          pendingThinking.endedAt = event.timestamp;
        }
        break;

      // Explicitly ignored: RUN_STARTED, RUN_FINISHED, RUN_ERROR,
      // STATE_SNAPSHOT, STATE_DELTA, MESSAGES_SNAPSHOT, CUSTOM,
      // STEP_STARTED, STEP_FINISHED, RAW, etc.
      default:
        break;
    }
  }

  // Drop empty assistant messages that only existed as tool-call holders but
  // ended up with neither content nor tool calls (e.g. abandoned runs).
  return messages.filter((m) => {
    if (m.role === "tool") return true;
    if (m.role !== "assistant") return true;
    const hasContent = typeof m.content === "string" && m.content.length > 0;
    const hasToolCalls = (m.toolCalls?.length ?? 0) > 0;
    return hasContent || hasToolCalls;
  });
}
