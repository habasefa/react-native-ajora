import { useCallback, useSyncExternalStore } from "react";
import { ProxiedAjoraRuntimeAgent } from "../../core";
import { useAgent, type UseAgentProps } from "./use-agent";

const NO_UPDATES: UseAgentProps["updates"] = [];

/**
 * Whether the connection of the agent's current answer broke and is being
 * repaired. The answer goes on by itself; this is only to tell the user.
 */
export function useIsReconnecting({
  agentId,
}: Pick<UseAgentProps, "agentId"> = {}): boolean {
  const { agent } = useAgent({ agentId, updates: NO_UPDATES });
  const source = agent instanceof ProxiedAjoraRuntimeAgent ? agent : undefined;
  return useSyncExternalStore(
    useCallback(
      (listener) => source?.onReconnectingChange(listener) ?? (() => {}),
      [source],
    ),
    () => source?.isReconnecting ?? false,
    () => false,
  );
}
