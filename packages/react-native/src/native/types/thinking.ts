import type { AssistantMessage } from "../../ag-ui";

/** What the agent thought before an answer. */
export interface ThinkingBlock {
  title?: string;
  text: string;
  /** When it began, in ms. Not every server keeps the times. */
  startedAt?: number;
  /** When it ended, in ms. Unset while the agent is thinking. */
  endedAt?: number;
}

/**
 * An answer as the chat shows it. AG-UI has reasoning as messages of its own
 * in `agent.messages`; the chat joins them with the answer that followed.
 */
export type AjoraAssistantMessage = AssistantMessage & {
  thinking?: ThinkingBlock;
};

/** What the agent is thinking while there is no answer yet. */
export interface LiveThinkingState {
  title?: string;
  text: string;
  isActive: boolean;
}
