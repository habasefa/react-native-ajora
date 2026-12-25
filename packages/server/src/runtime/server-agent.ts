import type { AbstractAgent, Message, RunAgentInput } from "@ag-ui/client";
import type { AjoraUser } from "./auth";

/** What tools and model pickers find in the run's context under `AJORA_CONTEXT`. */
export interface AjoraRunContext {
  user: AjoraUser;
  threadId: string;
  runId: string;
  /** `Authorization` and `x-*` headers of the request. */
  headers: Record<string, string>;
  /** The whole stored conversation, oldest first. Empty for stateless runs. */
  loadMessages: () => Promise<Message[]>;
}

export const AJORA_CONTEXT = "ajora";

export interface RunBinding {
  /** Aborted when the user stops the run or the server shuts down. */
  signal: AbortSignal;
  /** Only the client's own tools may be offered to the model. */
  clientToolsOnly: boolean;
  /** `AJORA_CONTEXT` and whatever the `beforeRun` hook set. */
  context: ReadonlyMap<string, unknown>;
}

/** An agent that runs in this process and can be told about its run. */
export interface ServerAgent extends AbstractAgent {
  bindRun(binding: RunBinding): void;
}

export function isServerAgent(agent: AbstractAgent): agent is ServerAgent {
  return "bindRun" in agent && typeof agent.bindRun === "function";
}

/** The client asked for a one-off answer that must not be stored. */
export function isStateless(input: RunAgentInput): boolean {
  const props = input.forwardedProps as
    | { stateless?: unknown; isEphemeral?: unknown }
    | undefined;
  // The suggestion engine of react-native-ajora sends only `isEphemeral`.
  return Boolean(props?.stateless || props?.isEphemeral);
}
