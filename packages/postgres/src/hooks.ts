import type { BaseEvent, Message, RunAgentInput } from "@ag-ui/client";
import type { PoolClient } from "pg";
import type { AjoraUser } from "@ajora/server";

/** Reaches the agent's tools and model picker as part of the run's context. */
export type RunContext = Pick<Map<string, unknown>, "set">;

export interface RunInfo {
  threadId: string;
  runId: string;
  user: AjoraUser;
  agentId: string;
  /** Nothing about this run is stored. */
  stateless: boolean;
  /** Only the app's suggestion tool may be used. */
  suggestionOnly: boolean;
  /** Images the model will see, including those from earlier messages. */
  imageCount: number;
  /** `Authorization` and `x-*` headers of the request. */
  headers: Record<string, string>;
  input: RunAgentInput;
}

export interface RunOutcome {
  /** The model finished and, unless stateless, the answer was stored. */
  succeeded: boolean;
  /** The model wrote some text; `fallbackMessage` does not count. */
  hasText: boolean;
  /** The run returned suggestions and nothing else. */
  onlySuggestions: boolean;
  events: readonly BaseEvent[];
}

export type RunDecision =
  | {
      allowed: true;
      /**
       * Called once when the run is over, whatever its outcome. The events it
       * returns are sent before RUN_FINISHED if it answers within 2 seconds.
       */
      finish?: (outcome: RunOutcome) => Promise<BaseEvent[] | void>;
    }
  /** The run does not start; the user is sent these events. */
  | { allowed: false; events: BaseEvent[] };

/** Where an app plugs its own rules into a run: quotas, billing, pushes. */
export interface RunnerHooks {
  /**
   * Decides whether a run may start, before the model is called. If it
   * throws, the run is refused.
   */
  beforeRun?: (run: RunInfo, context: RunContext) => Promise<RunDecision>;
  /**
   * Changes messages on their way to the model or to the history response,
   * for example to sign attachment URLs. The stored messages stay as they are.
   */
  prepareMessages?: (
    messages: Message[],
    caller: Pick<RunInfo, "user" | "headers">,
  ) => Promise<Message[]>;
  /**
   * Runs in the transaction that stores a completed answer, so what it writes
   * commits with the answer or not at all. If it throws, the answer is not
   * stored. It can be called again when a save is retried.
   */
  onSave?: (
    client: PoolClient,
    run: RunInfo & { title: string; events: readonly BaseEvent[] },
  ) => Promise<void>;
}
