import { AbstractAgent, HttpAgent } from "@ag-ui/client";
import {
  logger,
  RuntimeInfo,
  RuntimeModelInfo,
  AgentDescription,
} from "../../shared";
import { ProxiedAjoraRuntimeAgent } from "../agent";
import type { AjoraCore } from "./core";
import {
  AjoraCoreErrorCode,
  AjoraCoreRuntimeConnectionStatus,
  AjoraCoreFriendsAccess,
} from "./core-types";
import { AjoraRuntimeTransport } from "../types";

export interface AjoraCoreAddAgentParams {
  id: string;
  agent: AbstractAgent;
}

const RETRY_BASE_DELAY_MS = 1_000;
const RETRY_MAX_DELAY_MS = 30_000;
const INFO_TIMEOUT_MS = 15_000;

/** The runtime answered a `/info` request with an error status. */
class RuntimeInfoError extends Error {
  constructor(readonly status: number) {
    super(`Runtime info request failed with status ${status}`);
    this.name = "RuntimeInfoError";
  }
}

/**
 * Whether the same request may succeed later. A 4xx means that the URL or the
 * headers are wrong, except for a timeout (408), "too early" (425) and rate
 * limiting (429). Everything else, including a body that is not runtime info
 * (e.g. a Wi-Fi login page), can be temporary.
 */
function isRetryable(error: unknown): boolean {
  if (!(error instanceof RuntimeInfoError)) return true;
  const { status } = error;
  return status < 400 || status >= 500 || [408, 425, 429].includes(status);
}

/**
 * Manages agent registration, lifecycle, and runtime connectivity for AjoraCore.
 * Handles both local development agents and remote runtime agents.
 */
export class AgentRegistry {
  private _agents: Record<string, AbstractAgent> = {};
  private localAgents: Record<string, AbstractAgent> = {};
  private remoteAgents: Record<string, AbstractAgent> = {};
  private _models: RuntimeModelInfo[] = [];
  private _extraData: Record<string, unknown> = {};

  private _runtimeUrl?: string;
  private _runtimeVersion?: string;
  private _runtimeConnectionStatus: AjoraCoreRuntimeConnectionStatus =
    AjoraCoreRuntimeConnectionStatus.Disconnected;
  private _runtimeTransport: AjoraRuntimeTransport = "rest";

  // setRuntimeUrl, setRuntimeTransport and setHeaders are typically called
  // back-to-back in the provider's config-sync effect. Without coalescing they
  // trigger concurrent /info fetches and a cascade of status notifications,
  // each of which wakes every subscriber. At most one refresh is scheduled per
  // microtask, and callers can await it.
  private _scheduledUpdate: Promise<void> | null = null;

  // Identifies the latest connection attempt. An attempt that finds another
  // number here after waiting is out of date and must not change anything.
  private _attemptId = 0;
  private _failedAttempts = 0;
  private _retryTimer?: ReturnType<typeof setTimeout>;
  // The last failure, while it can still be retried automatically.
  private _canRetry = false;
  private _disposed = false;

  constructor(private core: AjoraCore) {}

  /**
   * Get all agents as a readonly record
   */
  get agents(): Readonly<Record<string, AbstractAgent>> {
    return this._agents;
  }

  get runtimeUrl(): string | undefined {
    return this._runtimeUrl;
  }

  get runtimeVersion(): string | undefined {
    return this._runtimeVersion;
  }

  get runtimeConnectionStatus(): AjoraCoreRuntimeConnectionStatus {
    return this._runtimeConnectionStatus;
  }

  get runtimeTransport(): AjoraRuntimeTransport {
    return this._runtimeTransport;
  }

  /**
   * Get models received from the runtime
   */
  get models(): Readonly<RuntimeModelInfo[]> {
    return this._models;
  }

  /**
   * Get extra data received from the runtime
   */
  get extraData(): Readonly<Record<string, unknown>> {
    return this._extraData;
  }

  /**
   * Initialize agents from configuration
   */
  initialize(agents: Record<string, AbstractAgent>): void {
    this.localAgents = this.assignAgentIds(agents);
    this.applyHeadersToAgents(this.localAgents);
    this._agents = this.localAgents;
  }

  /**
   * Set the runtime URL and update connection
   */
  setRuntimeUrl(runtimeUrl: string | undefined): void {
    const normalizedRuntimeUrl = runtimeUrl
      ? runtimeUrl.replace(/\/$/, "")
      : undefined;

    if (this._runtimeUrl === normalizedRuntimeUrl) {
      this.resumeRetries();
      return;
    }

    this._runtimeUrl = normalizedRuntimeUrl;
    this.scheduleRuntimeConnectionUpdate();
  }

  setRuntimeTransport(runtimeTransport: AjoraRuntimeTransport): void {
    if (this._runtimeTransport === runtimeTransport) {
      return;
    }

    this._runtimeTransport = runtimeTransport;
    this.scheduleRuntimeConnectionUpdate();
  }

  /**
   * React to new headers. They only matter to a connection that is not there
   * yet: a failed one may succeed now, and one in progress uses the old ones.
   */
  handleHeadersChanged(): void {
    if (
      this._runtimeConnectionStatus ===
        AjoraCoreRuntimeConnectionStatus.Error ||
      this._runtimeConnectionStatus ===
        AjoraCoreRuntimeConnectionStatus.Connecting
    ) {
      void this.scheduleRuntimeConnectionUpdate();
    }
  }

  /**
   * Fetch the runtime info again now, with the backoff reset, if the runtime is
   * not connected and no attempt is in progress. Never throws.
   */
  async retryConnection(): Promise<void> {
    if (
      !this._runtimeUrl ||
      this._runtimeConnectionStatus ===
        AjoraCoreRuntimeConnectionStatus.Connected ||
      this._runtimeConnectionStatus ===
        AjoraCoreRuntimeConnectionStatus.Connecting
    ) {
      return;
    }
    await this.scheduleRuntimeConnectionUpdate();
  }

  /**
   * Stop retrying in the background. Any later request to connect, including
   * setting the same runtime URL again, starts it again.
   */
  dispose(): void {
    this._disposed = true;
    clearTimeout(this._retryTimer);
  }

  private resumeRetries(): void {
    if (!this._disposed) return;
    this._disposed = false;
    if (this._canRetry) this.scheduleRetry();
  }

  /**
   * Replace whatever connection attempt or retry is in progress with a new one.
   * It starts in a microtask, so that a batch of synchronous setters in the same
   * tick produces a single request.
   */
  private scheduleRuntimeConnectionUpdate(): Promise<void> {
    this._attemptId++;
    this._failedAttempts = 0;
    this._canRetry = false;
    this._disposed = false;
    clearTimeout(this._retryTimer);

    this._scheduledUpdate ??= Promise.resolve().then(() => {
      this._scheduledUpdate = null;
      return this.updateRuntimeConnection();
    });
    return this._scheduledUpdate;
  }

  /** Try again later: 1 s, 2 s, 4 s... up to 30 s, minus up to half of it. */
  private scheduleRetry(): void {
    clearTimeout(this._retryTimer);
    const delay = Math.min(
      RETRY_BASE_DELAY_MS * 2 ** (this._failedAttempts - 1),
      RETRY_MAX_DELAY_MS,
    );
    this._retryTimer = setTimeout(
      () => void this.updateRuntimeConnection({ isRetry: true }),
      // The random part keeps clients from returning all at once after an outage.
      delay * (0.5 + Math.random() / 2),
    );
    // In Node a pending retry must not keep the process alive.
    (this._retryTimer as { unref?: () => void }).unref?.();
  }

  /**
   * Set all agents at once (for development use)
   */
  setAgents__unsafe_dev_only(agents: Record<string, AbstractAgent>): void {
    // Validate all agents before making any changes
    Object.entries(agents).forEach(([id, agent]) => {
      if (agent) {
        this.validateAndAssignAgentId(id, agent);
      }
    });
    this.localAgents = agents;
    this._agents = { ...this.localAgents, ...this.remoteAgents };
    this.applyHeadersToAgents(this._agents);
    void this.notifyAgentsChanged();
  }

  /**
   * Add a single agent (for development use)
   */
  addAgent__unsafe_dev_only({ id, agent }: AjoraCoreAddAgentParams): void {
    this.validateAndAssignAgentId(id, agent);
    this.localAgents[id] = agent;
    this.applyHeadersToAgent(agent);
    this._agents = { ...this.localAgents, ...this.remoteAgents };
    void this.notifyAgentsChanged();
  }

  /**
   * Remove an agent by ID (for development use)
   */
  removeAgent__unsafe_dev_only(id: string): void {
    delete this.localAgents[id];
    this._agents = { ...this.localAgents, ...this.remoteAgents };
    void this.notifyAgentsChanged();
  }

  /**
   * Get an agent by ID
   */
  getAgent(id: string): AbstractAgent | undefined {
    if (id in this._agents) {
      return this._agents[id] as AbstractAgent;
    }

    // Silently return undefined if we're still loading runtime agents
    if (
      this.runtimeUrl !== undefined &&
      (this.runtimeConnectionStatus ===
        AjoraCoreRuntimeConnectionStatus.Disconnected ||
        this.runtimeConnectionStatus ===
          AjoraCoreRuntimeConnectionStatus.Connecting)
    ) {
      return undefined;
    }

    console.warn(`Agent ${id} not found`);
    return undefined;
  }

  /**
   * Apply current headers to an agent
   */
  applyHeadersToAgent(agent: AbstractAgent): void {
    if (agent instanceof HttpAgent) {
      agent.headers = {
        ...(this.core as unknown as AjoraCoreFriendsAccess).headers,
      };
    }
  }

  /**
   * Apply current headers to all agents
   */
  applyHeadersToAgents(agents: Record<string, AbstractAgent>): void {
    Object.values(agents).forEach((agent) => {
      this.applyHeadersToAgent(agent);
    });
  }

  /**
   * Update runtime connection and fetch remote agents.
   *
   * An automatic retry stays in the `error` status until it succeeds, so that
   * the UI does not flicker between two states while the device is offline.
   */
  private async updateRuntimeConnection({
    isRetry = false,
  } = {}): Promise<void> {
    // Skip fetching on the server (SSR). React Native does not define
    // `window`, so a naive `typeof window === "undefined"` check would also
    // skip the fetch on RN — which is exactly the place we *most* need it,
    // since RN has no static prerender path. Detect RN explicitly via the
    // `navigator.product` UA marker, and only bail when we're in a Node
    // environment with no `window` (true SSR).
    const g = globalThis as {
      window?: unknown;
      navigator?: { product?: string };
    };
    const isReactNative = g.navigator?.product === "ReactNative";
    const isBrowser = typeof g.window !== "undefined";
    if (!isReactNative && !isBrowser) {
      return;
    }

    const prevStatus = this._runtimeConnectionStatus;
    const attemptId = ++this._attemptId;
    const isStale = () => attemptId !== this._attemptId;

    if (!this.runtimeUrl) {
      this._runtimeConnectionStatus =
        AjoraCoreRuntimeConnectionStatus.Disconnected;
      this._runtimeVersion = undefined;
      this.remoteAgents = {};
      this._agents = this.localAgents;
      this._models = [];
      this._extraData = {};

      if (prevStatus !== AjoraCoreRuntimeConnectionStatus.Disconnected) {
        await this.notifyRuntimeStatusChanged(
          AjoraCoreRuntimeConnectionStatus.Disconnected,
        );
      }
      await this.notifyAgentsChanged();
      return;
    }

    if (
      !isRetry &&
      prevStatus !== AjoraCoreRuntimeConnectionStatus.Connecting
    ) {
      this._runtimeConnectionStatus =
        AjoraCoreRuntimeConnectionStatus.Connecting;
      await this.notifyRuntimeStatusChanged(
        AjoraCoreRuntimeConnectionStatus.Connecting,
      );
      if (isStale()) return;
    }

    try {
      const runtimeInfoResponse = await this.fetchRuntimeInfo();
      if (isStale()) return;
      const {
        version,
        agents: agentDescriptions,
        models,
        extraData,
      } = runtimeInfoResponse;

      const agents: Record<string, AbstractAgent> = Object.fromEntries(
        Object.entries(agentDescriptions).map(([id, { description }]) => {
          const agent = new ProxiedAjoraRuntimeAgent({
            runtimeUrl: this.runtimeUrl,
            agentId: id, // Runtime agents always have their ID set correctly
            description: description,
            transport: this._runtimeTransport,
          });
          this.applyHeadersToAgent(agent);
          return [id, agent];
        }),
      );

      this.remoteAgents = agents;
      this._agents = { ...this.localAgents, ...this.remoteAgents };
      this._models = models ?? [];
      this._extraData = extraData ?? {};
      this._failedAttempts = 0;
      this._canRetry = false;
      this._runtimeConnectionStatus =
        AjoraCoreRuntimeConnectionStatus.Connected;
      this._runtimeVersion = version;

      await this.notifyRuntimeStatusChanged(
        AjoraCoreRuntimeConnectionStatus.Connected,
      );
      await this.notifyAgentsChanged();
    } catch (error) {
      if (isStale()) return;
      this._failedAttempts++;
      this._canRetry = isRetryable(error);
      if (this._canRetry && !this._disposed) {
        this.scheduleRetry();
      }
      // Reported already, and nothing changed.
      if (isRetry && this._canRetry) return;

      this._runtimeConnectionStatus = AjoraCoreRuntimeConnectionStatus.Error;
      this._runtimeVersion = undefined;
      this.remoteAgents = {};
      this._agents = this.localAgents;
      this._models = [];
      this._extraData = {};

      if (!isRetry) {
        await this.notifyRuntimeStatusChanged(
          AjoraCoreRuntimeConnectionStatus.Error,
        );
      }
      await this.notifyAgentsChanged();

      const message =
        error instanceof Error ? error.message : JSON.stringify(error);
      logger.warn(
        `Failed to load runtime info (${this.runtimeUrl}/info): ${message}`,
      );
      const runtimeError =
        error instanceof Error ? error : new Error(String(error));
      await (this.core as unknown as AjoraCoreFriendsAccess).emitError({
        error: runtimeError,
        code: AjoraCoreErrorCode.RUNTIME_INFO_FETCH_FAILED,
        context: {
          runtimeUrl: this.runtimeUrl,
        },
      });
    }
  }

  /** A server that accepts the connection but never answers counts as failed. */
  private async fetchRuntimeInfo(): Promise<RuntimeInfo> {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        this.requestRuntimeInfo(controller.signal),
        new Promise<never>((_, reject) => {
          timer = setTimeout(() => {
            reject(
              new Error(
                `Runtime info request got no answer within ${INFO_TIMEOUT_MS}ms`,
              ),
            );
            controller.abort();
          }, INFO_TIMEOUT_MS);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  }

  private async requestRuntimeInfo(signal: AbortSignal): Promise<RuntimeInfo> {
    if (!this.runtimeUrl) {
      throw new Error("Runtime URL is not set");
    }

    const baseHeaders = (this.core as unknown as AjoraCoreFriendsAccess)
      .headers;
    const headers: Record<string, string> = {
      ...baseHeaders,
    };

    if (this._runtimeTransport === "single") {
      if (!headers["Content-Type"]) {
        headers["Content-Type"] = "application/json";
      }
      const response = await fetch(this.runtimeUrl, {
        method: "POST",
        headers,
        body: JSON.stringify({ method: "info" }),
        signal,
      });
      if ("ok" in response && !(response as Response).ok) {
        throw new RuntimeInfoError(response.status);
      }
      return (await response.json()) as RuntimeInfo;
    }

    const response = await fetch(`${this.runtimeUrl}/info`, {
      headers,
      signal,
    });
    if ("ok" in response && !(response as Response).ok) {
      throw new RuntimeInfoError(response.status);
    }
    return (await response.json()) as RuntimeInfo;
  }

  /**
   * Assign agent IDs to a record of agents
   */
  private assignAgentIds(
    agents: Record<string, AbstractAgent>,
  ): Record<string, AbstractAgent> {
    Object.entries(agents).forEach(([id, agent]) => {
      if (agent) {
        this.validateAndAssignAgentId(id, agent);
      }
    });
    return agents;
  }

  /**
   * Validate and assign an agent ID
   */
  private validateAndAssignAgentId(
    registrationId: string,
    agent: AbstractAgent,
  ): void {
    if (agent.agentId && agent.agentId !== registrationId) {
      throw new Error(
        `Agent registration mismatch: Agent with ID "${agent.agentId}" cannot be registered under key "${registrationId}". ` +
          `The agent ID must match the registration key or be undefined.`,
      );
    }
    if (!agent.agentId) {
      agent.agentId = registrationId;
    }
  }

  /**
   * Notify subscribers of runtime status changes
   */
  private async notifyRuntimeStatusChanged(
    status: AjoraCoreRuntimeConnectionStatus,
  ): Promise<void> {
    await (this.core as unknown as AjoraCoreFriendsAccess).notifySubscribers(
      (subscriber) =>
        subscriber.onRuntimeConnectionStatusChanged?.({
          ajora: this.core,
          status,
        }),
      "Error in AjoraCore subscriber (onRuntimeConnectionStatusChanged):",
    );
  }

  /**
   * Notify subscribers of agent changes
   */
  private async notifyAgentsChanged(): Promise<void> {
    await (this.core as unknown as AjoraCoreFriendsAccess).notifySubscribers(
      (subscriber) =>
        subscriber.onAgentsChanged?.({
          ajora: this.core,
          agents: this._agents,
        }),
      "Subscriber onAgentsChanged error:",
    );
  }

  /**
   * Notify subscribers of model changes
   */
  private async notifyModelsChanged(): Promise<void> {
    await (this.core as unknown as AjoraCoreFriendsAccess).notifySubscribers(
      (subscriber) =>
        subscriber.onModelsChanged?.({
          ajora: this.core,
          models: this._models,
        }),
      "Subscriber onModelsChanged error:",
    );
  }
}
