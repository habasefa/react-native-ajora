import { useMemo } from "react";
import { useAgent, UseAgentUpdate } from "./use-agent";
import { useAgentMessages } from "./use-agent-messages";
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
  const { agent } = useAgent({
    agentId,
    updates: [UseAgentUpdate.OnRunStatusChanged],
  });
  const messages = useAgentMessages({ agentId });
  const last = agent.isRunning
    ? messages.filter(({ subagentRunId }) => !subagentRunId).at(-1)
    : undefined;
  const thought = last?.role === "reasoning" ? last : undefined;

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
