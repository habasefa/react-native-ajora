/**
 * The only door to AG-UI: nothing else in this package imports `@ag-ui/*`, so
 * a new version of the protocol is dealt with in this folder.
 */
export {
  type Interrupt,
  AbstractAgent,
  EventType,
  HttpAgent,
  PROTOCOL_VERSION,
  contentToText,
  type ActivityMessage,
  type AgentSubscriber,
  type AssistantMessage,
  type BaseEvent,
  type Context,
  type HttpAgentConfig,
  type Message,
  type MessagesSnapshotEvent,
  type ReasoningMessage,
  type RunAgentInput,
  type RunAgentParameters,
  type RunAgentResult,
  type RunErrorEvent,
  type RunFinishedEvent,
  type RunStartedEvent,
  type State,
  type StateDeltaEvent,
  type StateSnapshotEvent,
  type Tool,
  type ToolCall,
  type ToolMessage,
  type UserMessage,
} from "@ag-ui/client";
export { mediaPart, readMessages, type MediaPart } from "./messages";
export { resumableEvents } from "./resumable";
export { openStream, streamEvents } from "./stream";
