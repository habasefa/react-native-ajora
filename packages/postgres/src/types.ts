import type { Message } from "@ag-ui/client";
import type { Pool } from "pg";
import type { ImagePolicy } from "@ajora/server";
import type { RunnerHooks, RunInfo } from "./hooks";
import type { GeneratedTitle } from "./query";

export type PostgresAgentRunnerOptions = {
  /** Start of every table name, `ajora_` by default. */
  tablePrefix?: string;
  hooks?: RunnerHooks;
  /** Required to accept images; see `ImagePolicy`. */
  images?: ImagePolicy;
  /** How much of the conversation the model is sent; 32,000 tokens by default. */
  contextTokenBudget?: number;
  /**
   * Names a new thread from its first question, while the answer is written.
   * Null leaves it untitled.
   */
  generateTitle?: (
    firstMessage: Message,
    run: RunInfo,
  ) => Promise<GeneratedTitle | null>;
  /**
   * Only for apps too old to show RUN_ERROR: when an answer fails before its
   * first word, they are sent this text as if the agent had written it. Return
   * nothing for an app that can, for example after a look at `run.headers`.
   */
  fallbackMessage?: (run: RunInfo) => string | undefined;
} & (
  | {
      /** A pool you own: `shutdown` leaves it open. */
      pool: Pool;
      connectionString?: undefined;
    }
  | { pool?: undefined; connectionString: string }
);
