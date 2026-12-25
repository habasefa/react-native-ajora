import { EventType, type BaseEvent, type RunAgentInput } from "@ag-ui/client";

/** Said or done by a subagent, not by the agent that the user talks to. */
export const isOfSubagent = (item: object): boolean =>
  typeof (item as { subagentRunId?: unknown }).subagentRunId === "string";

export function hasVisibleText(events: readonly BaseEvent[]): boolean {
  return events.some(
    (event) =>
      event.type === EventType.TEXT_MESSAGE_CONTENT &&
      !isOfSubagent(event) &&
      Boolean((event as { delta?: string }).delta?.trim()),
  );
}

/** The answer continues in the app, which runs the tool and sends its result. */
export function awaitsClientTool(
  events: readonly BaseEvent[],
  tools: RunAgentInput["tools"],
): boolean {
  const names = new Set(tools.map((tool) => tool.name));
  const open = new Set<unknown>();
  for (const event of events) {
    if (isOfSubagent(event)) continue;
    const { toolCallId, toolCallName } = event as {
      toolCallId?: string;
      toolCallName?: string;
    };
    if (event.type === EventType.TOOL_CALL_START && names.has(toolCallName!)) {
      open.add(toolCallId);
    } else if (event.type === EventType.TOOL_CALL_RESULT) {
      open.delete(toolCallId);
    }
  }
  return open.size > 0;
}
