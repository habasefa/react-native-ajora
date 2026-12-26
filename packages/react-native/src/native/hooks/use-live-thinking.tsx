import { useCallback, useMemo, useSyncExternalStore } from "react";
import { useAgent } from "./use-agent";
import { toThinkingBlock } from "../lib/shown-messages";
import type { LiveThinkingState } from "../types/thinking";

export interface UseLiveThinkingProps {
  agentId?: string;
}

const IDLE: LiveThinkingState = { text: "", isActive: false };

/**
 * What an agent is thinking right now. Empty as soon as the answer starts:
 * from then on it is part of that message, see
 * {@link AjoraAssistantMessage.thinking}.
 */
export function useLiveThinking({
  agentId,
}: UseLiveThinkingProps = {}): LiveThinkingState {
  const { agent } = useAgent({ agentId, updates: [] });

  const subscribe = useCallback(
    (onChange: () => void) => {
      const { unsubscribe } = agent.subscribe({
        onMessagesChanged: onChange,
        onRunFinalized: onChange,
        onRunFailed: onChange,
      });
      return unsubscribe;
    },
    [agent],
  );
  // A message that did not change stays the same object.
  const getThought = () => {
    if (!agent.isRunning) return undefined;
    let index = agent.messages.length - 1;
    while (agent.messages[index]?.subagentRunId) index--;
    const last = agent.messages[index];
    return last?.role === "reasoning" ? last : undefined;
  };
  const thought = useSyncExternalStore(subscribe, getThought, getThought);

  return useMemo(() => {
    if (!thought) return IDLE;
    const { title, text, endedAt } = toThinkingBlock([thought]);
    return {
      ...(title ? { title } : {}),
      text,
      isActive: endedAt === undefined,
    };
  }, [thought]);
}
