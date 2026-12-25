import type { BaseEvent, RunErrorEvent } from "@ag-ui/client";
import { EventType } from "@ag-ui/client";

interface FinalizeRunOptions {
  stopRequested?: boolean;
  interruptionMessage?: string;
}

const defaultStopMessage = "Run stopped by user";
const defaultAbruptEndMessage = "Run ended without emitting a terminal event";

export function finalizeRunEvents(
  events: BaseEvent[],
  options: FinalizeRunOptions = {},
): BaseEvent[] {
  const { stopRequested = false, interruptionMessage } = options;

  const resolvedStopMessage = interruptionMessage ?? defaultStopMessage;
  const resolvedAbruptMessage =
    interruptionMessage && interruptionMessage !== defaultStopMessage
      ? interruptionMessage
      : defaultAbruptEndMessage;

  const appended: BaseEvent[] = [];

  const openMessages = new Map<string, BaseEvent>();
  const openSubagents = new Map<string, BaseEvent>();
  const openReasoning = new Map<string, BaseEvent>();
  const openToolCalls = new Map<
    string,
    {
      hasEnd: boolean;
      hasResult: boolean;
      origin: { subagentRunId?: string };
    }
  >();

  for (const event of events) {
    const { messageId = "", subagentRunId } = event as {
      messageId?: string;
      subagentRunId?: string;
    };
    const origin = subagentRunId ? { subagentRunId } : {};
    switch (event.type) {
      case EventType.SUBAGENT_STARTED:
        openSubagents.set(subagentRunId!, {
          type: EventType.SUBAGENT_ERROR,
          subagentRunId,
          code: "CANCELLED",
          message: "The answer ended before the subagent was done.",
        });
        break;
      case EventType.SUBAGENT_FINISHED:
      case EventType.SUBAGENT_ERROR:
        openSubagents.delete(subagentRunId!);
        break;
      // Closed in the reverse order: a message before the span around it.
      case EventType.REASONING_START:
        openReasoning.set(`span ${messageId}`, {
          type: EventType.REASONING_END,
          messageId,
          ...origin,
        });
        break;
      case EventType.REASONING_END:
        openReasoning.delete(`span ${messageId}`);
        break;
      case EventType.REASONING_MESSAGE_START:
        openReasoning.set(messageId, {
          type: EventType.REASONING_MESSAGE_END,
          messageId,
          ...origin,
        });
        break;
      case EventType.REASONING_MESSAGE_END:
        openReasoning.delete(messageId);
        break;
      case EventType.TEXT_MESSAGE_START: {
        openMessages.set(messageId, {
          type: EventType.TEXT_MESSAGE_END,
          messageId,
          ...origin,
        });
        break;
      }
      case EventType.TEXT_MESSAGE_END: {
        openMessages.delete(messageId);
        break;
      }
      case EventType.TOOL_CALL_START: {
        const toolCallId = (event as { toolCallId?: string }).toolCallId;
        if (typeof toolCallId === "string") {
          openToolCalls.set(toolCallId, {
            hasEnd: false,
            hasResult: false,
            origin,
          });
        }
        break;
      }
      case EventType.TOOL_CALL_END: {
        const toolCallId = (event as { toolCallId?: string }).toolCallId;
        const info = toolCallId ? openToolCalls.get(toolCallId) : undefined;
        if (info) {
          info.hasEnd = true;
        }
        break;
      }
      case EventType.TOOL_CALL_RESULT: {
        const toolCallId = (event as { toolCallId?: string }).toolCallId;
        const info = toolCallId ? openToolCalls.get(toolCallId) : undefined;
        if (info) {
          info.hasResult = true;
        }
        break;
      }
      default:
        break;
    }
  }

  const hasRunFinished = events.some(
    (event) => event.type === EventType.RUN_FINISHED,
  );
  const hasRunError = events.some(
    (event) => event.type === EventType.RUN_ERROR,
  );
  const hasTerminalEvent = hasRunFinished || hasRunError;
  const terminalEventMissing = !hasTerminalEvent;

  for (const endEvent of [...openReasoning.values()].reverse()) {
    events.push(endEvent);
    appended.push(endEvent);
  }

  for (const endEvent of openMessages.values()) {
    events.push(endEvent);
    appended.push(endEvent);
  }

  for (const [toolCallId, info] of openToolCalls) {
    if (!info.hasEnd) {
      const endEvent = {
        type: EventType.TOOL_CALL_END,
        toolCallId,
        ...info.origin,
      } as BaseEvent;
      events.push(endEvent);
      appended.push(endEvent);
    }

    if (terminalEventMissing && !info.hasResult) {
      const resultEvent = {
        type: EventType.TOOL_CALL_RESULT,
        toolCallId,
        messageId: `${toolCallId}-result`,
        role: "tool",
        ...info.origin,
        content: JSON.stringify(
          stopRequested
            ? {
                status: "stopped",
                reason: "stop_requested",
                message: resolvedStopMessage,
              }
            : {
                status: "error",
                reason: "missing_terminal_event",
                message: resolvedAbruptMessage,
              },
        ),
      } as BaseEvent;
      events.push(resultEvent);
      appended.push(resultEvent);
    }
  }

  // One that another started ends before it.
  for (const endEvent of [...openSubagents.values()].reverse()) {
    events.push(endEvent);
    appended.push(endEvent);
  }

  if (terminalEventMissing) {
    if (stopRequested) {
      const finishedEvent = {
        type: EventType.RUN_FINISHED,
      } as BaseEvent;
      events.push(finishedEvent);
      appended.push(finishedEvent);
    } else {
      const errorEvent: RunErrorEvent = {
        type: EventType.RUN_ERROR,
        message: resolvedAbruptMessage,
        code: "INCOMPLETE_STREAM",
      };
      events.push(errorEvent);
      appended.push(errorEvent);
    }
  }

  return appended;
}
