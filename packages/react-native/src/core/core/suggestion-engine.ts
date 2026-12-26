import { AbstractAgent, Message, Tool } from "../../ag-ui";
import { AjoraError, randomUUID, partialJSONParse } from "../../shared";
import { AjoraCoreErrorCode, type AjoraCoreFriendsAccess } from "./core-types";
import { toRunError } from "../utils/run-error";
import {
  DynamicSuggestionsConfig,
  StaticSuggestionsConfig,
  Suggestion,
  SuggestionsConfig,
} from "../types";

export type AjoraCoreGetSuggestionsResult = {
  suggestions: Suggestion[];
  isLoading: boolean;
};

/**
 * Manages suggestion generation, streaming, and lifecycle for AjoraCore.
 * Handles both dynamic (AI-generated) and static suggestions.
 */
export class SuggestionEngine {
  private _suggestionsConfig: Record<string, SuggestionsConfig> = {};
  private _suggestions: Record<string, Record<string, Suggestion[]>> = {};
  private _runningSuggestions: Record<string, AbstractAgent[]> = {};
  /** The config that each group of suggestions came from. */
  private _configOfSuggestions = new Map<string, string>();

  constructor(private core: AjoraCoreFriendsAccess) {}

  /**
   * Initialize with suggestion configs
   */
  initialize(suggestionsConfig: SuggestionsConfig[]): void {
    for (const config of suggestionsConfig) {
      this._suggestionsConfig[randomUUID()] = config;
    }
  }

  /**
   * Add a suggestion configuration
   * @returns The ID of the created config
   */
  addSuggestionsConfig(config: SuggestionsConfig): string {
    const id = randomUUID();
    this._suggestionsConfig[id] = config;
    void this.notifySuggestionsConfigChanged();
    return id;
  }

  /**
   * Remove a suggestion configuration by ID, with the suggestions that came
   * from it. A request that is still running for it is stopped.
   */
  removeSuggestionsConfig(id: string): void {
    delete this._suggestionsConfig[id];
    void this.notifySuggestionsConfigChanged();
    for (const agentId of Object.keys(this._suggestions)) {
      this.clearSuggestionsOfConfig(id, agentId);
    }
  }

  private clearSuggestionsOfConfig(configId: string, agentId: string): void {
    const groups = this._suggestions[agentId] ?? {};
    const removed = Object.keys(groups).filter(
      (id) => this._configOfSuggestions.get(id) === configId,
    );
    if (removed.length === 0) return;

    this._suggestions[agentId] = Object.fromEntries(
      Object.entries(groups).filter(([id]) => !removed.includes(id)),
    );
    for (const id of removed) this._configOfSuggestions.delete(id);

    const running = this._runningSuggestions[agentId] ?? [];
    const stopped = running.filter((agent) => removed.includes(agent.threadId));
    const remaining = running.filter((agent) => !stopped.includes(agent));
    // Before aborting, so that a stopped request is not reported as a failure.
    if (remaining.length > 0) this._runningSuggestions[agentId] = remaining;
    else delete this._runningSuggestions[agentId];
    for (const agent of stopped) agent.abortRun();

    void this.notifySuggestionsChanged(
      agentId,
      Object.values(this._suggestions[agentId]).flat(),
    );
    if (stopped.length > 0 && remaining.length === 0) {
      void this.notifySuggestionsFinishedLoading(agentId);
    }
  }

  /**
   * Reload suggestions for a specific agent
   * This triggers generation of new suggestions based on current configs
   */
  public reloadSuggestions(agentId: string): void {
    this.clearSuggestions(agentId);

    // Get agent to check message count for availability filtering
    const agent = this.core.getAgent(
      agentId,
    );
    if (!agent) {
      return;
    }

    const messageCount = agent.messages?.length ?? 0;
    let hasAnySuggestions = false;

    for (const [configId, config] of Object.entries(this._suggestionsConfig)) {
      // Check if config applies to this agent
      if (
        config.consumerAgentId !== undefined &&
        config.consumerAgentId !== "*" &&
        config.consumerAgentId !== agentId
      ) {
        continue;
      }

      // Check availability based on message count
      if (!this.shouldShowSuggestions(config, messageCount)) {
        continue;
      }

      const suggestionId = randomUUID();
      this._configOfSuggestions.set(suggestionId, configId);

      if (isDynamicSuggestionsConfig(config)) {
        if (!hasAnySuggestions) {
          hasAnySuggestions = true;
          void this.notifySuggestionsStartedLoading(agentId);
        }
        this.generateSuggestions(suggestionId, config, agentId).catch((error) => {
          this.reportFailure(error, agentId);
          // Ensure loading state is cleared even on unhandled errors.
          this.finalizeSuggestions(suggestionId, agentId);
          const running = this._runningSuggestions[agentId];
          if (!running || running.length === 0) {
            delete this._runningSuggestions[agentId];
            void this.notifySuggestionsFinishedLoading(agentId);
          }
        });
      } else if (isStaticSuggestionsConfig(config)) {
        this.addStaticSuggestions(suggestionId, config, agentId);
      }
    }
  }

  /**
   * Clear all suggestions for a specific agent
   */
  public clearSuggestions(agentId: string): void {
    const runningAgents = this._runningSuggestions[agentId];
    const wasLoading = Boolean(runningAgents && runningAgents.length > 0);
    if (runningAgents) {
      for (const agent of runningAgents) {
        agent.abortRun();
      }
      delete this._runningSuggestions[agentId];
    }
    for (const id of Object.keys(this._suggestions[agentId] ?? {})) {
      this._configOfSuggestions.delete(id);
    }
    this._suggestions[agentId] = {};

    void this.notifySuggestionsChanged(agentId, []);
    if (wasLoading) {
      void this.notifySuggestionsFinishedLoading(agentId);
    }
  }

  /**
   * Get current suggestions for an agent
   */
  public getSuggestions(agentId: string): AjoraCoreGetSuggestionsResult {
    const suggestions = Object.values(this._suggestions[agentId] ?? {}).flat();
    const isLoading = (this._runningSuggestions[agentId]?.length ?? 0) > 0;
    return { suggestions, isLoading };
  }

  /**
   * The chat works without suggestions, so a failure is only reported to the
   * app, not to the user.
   */
  private reportFailure(
    error: unknown,
    agentId: string,
    provider?: AbstractAgent,
  ): void {
    const wasCleared =
      provider && !this._runningSuggestions[agentId]?.includes(provider);
    if (wasCleared) return;
    void this.core.emitError({
      error,
      code: AjoraCoreErrorCode.SUGGESTIONS_FAILED,
      context: { agentId },
    });
  }

  /**
   * Generate suggestions using a provider agent
   */
  private async generateSuggestions(
    suggestionId: string,
    config: DynamicSuggestionsConfig,
    consumerAgentId: string,
  ): Promise<void> {
    let agent: AbstractAgent | undefined = undefined;
    try {
      const suggestionsProviderAgent = this.core.getAgent(
        config.providerAgentId ?? "default",
      );
      if (!suggestionsProviderAgent) {
        throw new AjoraError(
          `Suggestions provider agent not found: ${config.providerAgentId ?? "default"}`,
          { kind: "configuration" },
        );
      }
      const suggestionsConsumerAgent = this.core.getAgent(consumerAgentId);
      if (!suggestionsConsumerAgent) {
        throw new AjoraError(
          `Suggestions consumer agent not found: ${consumerAgentId}`,
          { kind: "configuration" },
        );
      }

      const clonedAgent: AbstractAgent = suggestionsProviderAgent.clone();
      agent = clonedAgent;

      // Initialize suggestion storage BEFORE configuring the cloned agent.
      // The agent's addMessage/setMessages can synchronously trigger
      // onMessagesChanged → extractSuggestions, which reads these maps.
      this._suggestions[consumerAgentId] = {
        ...(this._suggestions[consumerAgentId] ?? {}),
        [suggestionId]: [],
      };
      this._runningSuggestions[consumerAgentId] = [
        ...(this._runningSuggestions[consumerAgentId] ?? []),
        agent,
      ];

      agent.threadId = suggestionId;
      agent.messages = JSON.parse(
        JSON.stringify(suggestionsConsumerAgent.messages),
      );
      agent.state = JSON.parse(JSON.stringify(suggestionsConsumerAgent.state));
      // An open question to the user is not for this run to answer.
      agent.pendingInterrupts = [];

      agent.addMessage({
        id: suggestionId,
        role: "user",
        content: [
          `Suggest what the user could say next. Provide clear, highly relevant suggestions by calling the \`ajoraSuggest\` tool.`,
          `Provide at least ${config.minSuggestions ?? 1} and at most ${config.maxSuggestions ?? 3} suggestions.`,
          `The user has the following tools available: ${JSON.stringify(this.core.buildFrontendTools(consumerAgentId))}.`,
          ` ${config.instructions}`,
        ].join("\n"),
      });

      await agent.runAgent(
        {
          context: Object.values(
            this.core.context,
          ),
          forwardedProps: {
            ...this.core.properties,
            isEphemeral: true,
            toolChoice: {
              type: "function",
              function: { name: "ajoraSuggest" },
            },
          },
          tools: [createSuggestTool(config.titleDescription)],
        },
        {
          onMessagesChanged: ({ messages }) => {
            this.extractSuggestions(
              messages,
              suggestionId,
              consumerAgentId,
              true,
            );
          },
          onRunErrorEvent: ({ event }) => {
            this.reportFailure(toRunError(event), consumerAgentId, clonedAgent);
          },
        },
      );
    } catch (error) {
      this.reportFailure(error, consumerAgentId, agent);
    } finally {
      // Finalize suggestions by marking them as no longer loading
      this.finalizeSuggestions(suggestionId, consumerAgentId);

      // Remove this agent from running suggestions
      const runningAgents = this._runningSuggestions[consumerAgentId];
      if (agent && runningAgents) {
        const filteredAgents = runningAgents.filter((a) => a !== agent);
        this._runningSuggestions[consumerAgentId] = filteredAgents;

        // If no more suggestions are running, emit loading end event
        if (filteredAgents.length === 0) {
          delete this._runningSuggestions[consumerAgentId];
          await this.notifySuggestionsFinishedLoading(consumerAgentId);
        }
      }
    }
  }

  /**
   * Finalize suggestions by marking them as no longer loading
   */
  private finalizeSuggestions(
    suggestionId: string,
    consumerAgentId: string,
  ): void {
    const agentSuggestions = this._suggestions[consumerAgentId];
    const currentSuggestions = agentSuggestions?.[suggestionId];

    if (
      agentSuggestions &&
      currentSuggestions &&
      currentSuggestions.length > 0
    ) {
      // Filter out empty suggestions and mark remaining as no longer loading
      const finalizedSuggestions = currentSuggestions
        .filter(
          (suggestion) => suggestion.title !== "" || suggestion.message !== "",
        )
        .map((suggestion) => ({
          ...suggestion,
          isLoading: false,
        }));

      if (finalizedSuggestions.length > 0) {
        agentSuggestions[suggestionId] = finalizedSuggestions;
      } else {
        delete agentSuggestions[suggestionId];
      }

      // Get all aggregated suggestions for this agent
      const allSuggestions = Object.values(
        this._suggestions[consumerAgentId] ?? {},
      ).flat();

      void this.notifySuggestionsChanged(
        consumerAgentId,
        allSuggestions,
        "finalized",
      );
    }
  }

  /**
   * Extract suggestions from messages (called during streaming)
   */
  extractSuggestions(
    messages: readonly Message[],
    suggestionId: string,
    consumerAgentId: string,
    isRunning: boolean,
  ): void {
    const idx = messages.findIndex((message) => message.id === suggestionId);
    if (idx == -1) {
      return;
    }

    const suggestions: Suggestion[] = [];
    const newMessages = messages.slice(idx + 1);

    for (const message of newMessages) {
      if (message.role === "assistant" && message.toolCalls) {
        for (const toolCall of message.toolCalls) {
          if (toolCall.function.name === "ajoraSuggest") {
            // Join all argument chunks into a single string for parsing
            // arguments can be either a string or an array of strings
            const fullArgs = Array.isArray(toolCall.function.arguments)
              ? toolCall.function.arguments.join("")
              : toolCall.function.arguments;
            const parsed = partialJSONParse(fullArgs);
            if (
              parsed &&
              typeof parsed === "object" &&
              "suggestions" in parsed
            ) {
              const parsedSuggestions = (parsed as any).suggestions;
              if (Array.isArray(parsedSuggestions)) {
                for (const item of parsedSuggestions) {
                  if (item && typeof item === "object" && "title" in item) {
                    suggestions.push({
                      title: item.title ?? "",
                      message: item.message ?? "",
                      isLoading: false, // Will be set correctly below
                    });
                  }
                }
              }
            }
          }
        }
      }
    }

    // Set isLoading for the last suggestion if still running
    if (isRunning && suggestions.length > 0) {
      suggestions[suggestions.length - 1]!.isLoading = true;
    }

    const agentSuggestions = this._suggestions[consumerAgentId];
    // Only write if this suggestionId was initialized and hasn't been wiped by
    // a subsequent clearSuggestions(). clearSuggestions replaces the map with
    // `{}`, so any post-abort events from a cancelled clone would otherwise
    // silently re-populate state under a key that no longer belongs.
    if (agentSuggestions && agentSuggestions[suggestionId] !== undefined) {
      agentSuggestions[suggestionId] = suggestions;

      // Get all aggregated suggestions for this agent
      const allSuggestions = Object.values(
        this._suggestions[consumerAgentId] ?? {},
      ).flat();

      void this.notifySuggestionsChanged(
        consumerAgentId,
        allSuggestions,
        "suggestions changed",
      );
    }
  }

  /**
   * Notify subscribers of suggestions config changes
   */
  private async notifySuggestionsConfigChanged(): Promise<void> {
    await this.core.notifySubscribers(
      (subscriber) =>
        subscriber.onSuggestionsConfigChanged?.({
          ajora: this.core,
          suggestionsConfig: this._suggestionsConfig,
        }),
      "Subscriber onSuggestionsConfigChanged error:",
    );
  }

  /**
   * Notify subscribers of suggestions changes
   */
  private async notifySuggestionsChanged(
    agentId: string,
    suggestions: Suggestion[],
    context: string = "",
  ): Promise<void> {
    await this.core.notifySubscribers(
      (subscriber) =>
        subscriber.onSuggestionsChanged?.({
          ajora: this.core,
          agentId,
          suggestions,
        }),
      `Subscriber onSuggestionsChanged error: ${context}`,
    );
  }

  /**
   * Notify subscribers that suggestions started loading
   */
  private async notifySuggestionsStartedLoading(
    agentId: string,
  ): Promise<void> {
    await this.core.notifySubscribers(
      (subscriber) =>
        subscriber.onSuggestionsStartedLoading?.({
          ajora: this.core,
          agentId,
        }),
      "Subscriber onSuggestionsStartedLoading error:",
    );
  }

  /**
   * Notify subscribers that suggestions finished loading
   */
  private async notifySuggestionsFinishedLoading(
    agentId: string,
  ): Promise<void> {
    await this.core.notifySubscribers(
      (subscriber) =>
        subscriber.onSuggestionsFinishedLoading?.({
          ajora: this.core,
          agentId,
        }),
      "Subscriber onSuggestionsFinishedLoading error:",
    );
  }

  /**
   * Check if suggestions should be shown based on availability and message count
   */
  private shouldShowSuggestions(
    config: SuggestionsConfig,
    messageCount: number,
  ): boolean {
    const availability = config.available;

    // Default behavior if no availability specified
    if (!availability) {
      if (isDynamicSuggestionsConfig(config)) {
        return messageCount > 0; // Default: after-first-message
      } else {
        return messageCount === 0; // Default: before-first-message
      }
    }

    switch (availability) {
      case "disabled":
        return false;
      case "before-first-message":
        return messageCount === 0;
      case "after-first-message":
        return messageCount > 0;
      case "always":
        return true;
      default:
        return false;
    }
  }

  /**
   * Add static suggestions directly without AI generation
   */
  private addStaticSuggestions(
    suggestionId: string,
    config: StaticSuggestionsConfig,
    consumerAgentId: string,
  ): void {
    // Mark all as not loading since they're static
    const suggestions = config.suggestions.map((s) => ({
      ...s,
      isLoading: false,
    }));

    // Store suggestions
    this._suggestions[consumerAgentId] = {
      ...(this._suggestions[consumerAgentId] ?? {}),
      [suggestionId]: suggestions,
    };

    // Notify subscribers
    const allSuggestions = Object.values(
      this._suggestions[consumerAgentId] ?? {},
    ).flat();

    void this.notifySuggestionsChanged(
      consumerAgentId,
      allSuggestions,
      "static suggestions added",
    );
  }
}

/**
 * Type guard for dynamic suggestions config
 */
function isDynamicSuggestionsConfig(
  config: SuggestionsConfig,
): config is DynamicSuggestionsConfig {
  return "instructions" in config;
}

/**
 * Type guard for static suggestions config
 */
function isStaticSuggestionsConfig(
  config: SuggestionsConfig,
): config is StaticSuggestionsConfig {
  return "suggestions" in config;
}

/**
 * The tool definition for AI-generated suggestions
 */
const createSuggestTool = (
  titleDescription = "The title of the suggestion. This is shown as a button and should be short.",
): Tool => ({
  name: "ajoraSuggest",
  description: "Suggest what the user could say next",
  parameters: {
    type: "object",
    properties: {
      suggestions: {
        type: "array",
        description: "List of suggestions shown to the user as buttons.",
        items: {
          type: "object",
          properties: {
            title: {
              type: "string",
              description: titleDescription,
            },
            message: {
              type: "string",
              description:
                "The message to send when the suggestion is clicked. This should be a clear, complete sentence " +
                "and will be sent as an instruction to the AI.",
            },
          },
          required: ["title", "message"],
        },
      },
    },
    required: ["suggestions"],
  },
});
