import { useAjora } from "../providers/AjoraProvider";
import { useMemo, useSyncExternalStore } from "react";
import { AjoraError, DEFAULT_AGENT_ID } from "../../shared";
import { AbstractAgent } from "../../ag-ui";
import {
  ProxiedAjoraRuntimeAgent,
  AjoraCoreRuntimeConnectionStatus,
} from "../../core";
import { agentStoreOf, type AgentChanges } from "../lib/agent-store";

export enum UseAgentUpdate {
  OnMessagesChanged = "OnMessagesChanged",
  OnStateChanged = "OnStateChanged",
  OnRunStatusChanged = "OnRunStatusChanged",
}

const ALL_UPDATES: UseAgentUpdate[] = [
  UseAgentUpdate.OnMessagesChanged,
  UseAgentUpdate.OnStateChanged,
  UseAgentUpdate.OnRunStatusChanged,
];

const PARTS: Record<UseAgentUpdate, keyof AgentChanges> = {
  [UseAgentUpdate.OnMessagesChanged]: "messages",
  [UseAgentUpdate.OnStateChanged]: "state",
  [UseAgentUpdate.OnRunStatusChanged]: "runStatus",
};

const subscribeToNothing = () => () => {};

export interface UseAgentProps {
  agentId?: string;
  /** Which changes redraw the component. All of them by default. */
  updates?: UseAgentUpdate[];
}

/**
 * An agent, and a redraw when it changes. While an answer arrives, the redraws
 * are limited to what a screen needs. To show the messages, use
 * `useAgentMessages`.
 */
export function useAgent({
  agentId = DEFAULT_AGENT_ID,
  updates = ALL_UPDATES,
}: UseAgentProps = {}): { agent: AbstractAgent } {
  const { ajora } = useAjora();
  const registered = ajora.getAgent(agentId);
  const isRuntimeConfigured = ajora.runtimeUrl !== undefined;
  const isConnected =
    ajora.runtimeConnectionStatus === AjoraCoreRuntimeConnectionStatus.Connected;

  // Stands in until the runtime says which agents it has.
  const needsProvisional = !registered && isRuntimeConfigured && !isConnected;
  const headers = JSON.stringify(ajora.headers);
  const provisional = useMemo(() => {
    if (!needsProvisional) return undefined;
    const agent = new ProxiedAjoraRuntimeAgent({
      runtimeUrl: ajora.runtimeUrl,
      agentId,
      transport: ajora.runtimeTransport,
    });
    agent.headers = JSON.parse(headers);
    return agent;
  }, [
    needsProvisional,
    agentId,
    ajora.runtimeUrl,
    ajora.runtimeTransport,
    headers,
  ]);

  const agent = registered ?? provisional;
  if (!agent) {
    const knownAgents = Object.keys(ajora.agents ?? {});
    throw new AjoraError(
      `useAgent: Agent '${agentId}' not found after runtime sync (${
        isRuntimeConfigured
          ? `runtimeUrl=${ajora.runtimeUrl}`
          : "no runtimeUrl"
      }). ` +
        (knownAgents.length
          ? `Known agents: [${knownAgents.join(", ")}]`
          : "No agents registered.") +
        " Verify your runtime /info and/or agents__unsafe_dev_only.",
      { kind: "configuration" },
    );
  }

  const { subscribe, getChanges } = agentStoreOf(agent);
  const countChanges = () => {
    if (updates.length === 0) return 0;
    const changes = getChanges();
    return updates.reduce((sum, update) => sum + changes[PARTS[update]], 0);
  };
  useSyncExternalStore(
    updates.length > 0 ? subscribe : subscribeToNothing,
    countChanges,
    countChanges,
  );

  return { agent };
}
