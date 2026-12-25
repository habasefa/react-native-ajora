import type { AbstractAgent } from "@ag-ui/client";
import type { AgentRunner } from "./agent-runner";
import {
  resolveAuthenticate,
  type Authenticate,
  type AuthOptions,
} from "./auth";
import { InMemoryAgentRunner } from "./in-memory";
import type { TranscriptionService } from "./transcription-service";

// Two folders up from both `src/runtime` and `dist/runtime`.
// eslint-disable-next-line @typescript-eslint/no-require-imports
export const VERSION = (require("../../package.json") as { version: string })
  .version;

export interface ModelInfo {
  id: string;
  name: string;
  provider: string;
}

export type AjoraRuntimeOptions = AuthOptions & {
  agents: Record<string, AbstractAgent>;
  /** Where chats live. Without one they are kept in memory and lost on restart. */
  runner?: AgentRunner;
  /** Models the app may show, with any other details it needs. */
  models?: ReadonlyArray<ModelInfo | (ModelInfo & Record<string, unknown>)>;
  /** Anything else signed-in clients should receive from `/info`. */
  extraData?: Record<string, unknown>;
  transcriptionService?: TranscriptionService;
  /**
   * Also send the caller's `Authorization` and `x-*` headers to agents that
   * run on another server. Only for servers you trust with your users' tokens.
   */
  forwardHeadersToAgents?: boolean;
};

export class AjoraRuntime {
  readonly authenticate: Authenticate;
  readonly agents: Record<string, AbstractAgent>;
  readonly runner: AgentRunner;
  readonly models: readonly ModelInfo[];
  readonly extraData: Record<string, unknown>;
  readonly transcriptionService?: TranscriptionService;
  readonly forwardHeadersToAgents: boolean;

  constructor(options: AjoraRuntimeOptions) {
    this.authenticate = resolveAuthenticate(options);
    if (Object.keys(options.agents ?? {}).length === 0) {
      throw new Error("Ajora needs at least one agent.");
    }
    this.agents = options.agents;
    if (!options.runner && process.env.NODE_ENV === "production") {
      console.warn(
        "[ajora] No `runner` was given: chats are kept in memory and lost on restart.",
      );
    }
    this.runner = options.runner ?? new InMemoryAgentRunner();
    this.models = options.models ?? [];
    this.extraData = options.extraData ?? {};
    this.transcriptionService = options.transcriptionService;
    this.forwardHeadersToAgents = options.forwardHeadersToAgents ?? false;
  }
}
