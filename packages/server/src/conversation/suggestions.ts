import { EventType, type BaseEvent } from "@ag-ui/client";

/** Client tool react-native-ajora uses to receive "what to ask next". */
export const SUGGESTION_TOOL_NAME = "ajoraSuggest";

/**
 * Whether a run may only produce suggestions. The stateless flag comes from
 * the client, so on its own it proves nothing: the run must also offer the
 * suggestion tool and nothing else. The agent then disables its server tools,
 * and `producedOnlySuggestions` checks what actually came back.
 */
export function isSuggestionOnlyRun(
  stateless: boolean,
  tools: ReadonlyArray<{ name: string }> | undefined,
): boolean {
  return (
    stateless && tools?.length === 1 && tools[0].name === SUGGESTION_TOOL_NAME
  );
}

/** True when the run returned suggestions and no other tool call or text. */
export function producedOnlySuggestions(events: BaseEvent[]): boolean {
  const toolNames: unknown[] = [];
  for (const event of events) {
    if (event.type === EventType.RUN_ERROR) return false;
    if (
      event.type === EventType.TEXT_MESSAGE_CONTENT &&
      (event as { delta?: string }).delta?.trim()
    ) {
      return false;
    }
    if (event.type === EventType.TOOL_CALL_START) {
      toolNames.push((event as { toolCallName?: string }).toolCallName);
    }
  }
  return (
    toolNames.length > 0 &&
    toolNames.every((name) => name === SUGGESTION_TOOL_NAME)
  );
}
