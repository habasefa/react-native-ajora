import { useSyncExternalStore } from "react";
import type { Message } from "../../ag-ui";
import { agentStoreOf } from "../lib/agent-store";
import { useAgent, type UseAgentProps } from "./use-agent";

const NO_UPDATES: UseAgentProps["updates"] = [];

/**
 * The messages of an agent for showing them: text appears at an even pace while
 * an answer arrives, and the array and each message in it stay the same objects
 * until they change, so rows can be memoized.
 *
 * `agent.messages` has what arrived so far. Use that for anything but the
 * screen.
 */
export function useAgentMessages({
  agentId,
}: Pick<UseAgentProps, "agentId"> = {}): Message[] {
  const { agent } = useAgent({ agentId, updates: NO_UPDATES });
  const { subscribe, getMessages } = agentStoreOf(agent);
  return useSyncExternalStore(subscribe, getMessages, getMessages);
}
