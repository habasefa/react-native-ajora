import type { AbstractAgent, Message } from "../../ag-ui";

/**
 * Time between two updates of the screen while an answer arrives. Timers run
 * with the next frame, so this is every second frame of 60 per second.
 */
const UPDATE_INTERVAL_MS = 30;
/**
 * How long it takes to show text that arrived. Networks deliver it in bursts;
 * spread over this time, it appears evenly. The more is left, the faster.
 */
const REVEAL_MS = 250;
/** The slowest pace, or the last characters would trickle in. */
const MIN_CHARACTERS_PER_MS = 0.2;

export type AgentChanges = Record<"messages" | "state" | "runStatus", number>;

/**
 * What the screen shows of an agent.
 *
 * An agent changes with every token, a hundred times per second or more, and
 * each redraw lays out the whole answer again. So changes are collected: the
 * screen follows at most 30 times per second, and less often on a phone that
 * is slow to draw, which leaves time for typing and scrolling. That a run
 * started, ended or failed is shown at once, with everything it brought.
 */
class AgentStore {
  /** The same array until a message changes, unlike the one of the agent. */
  private messages: Message[] = [];
  /** How often each part changed on the screen. */
  private changes: AgentChanges = { messages: 0, state: 0, runStatus: 0 };
  private hasNewState = false;

  private readonly listeners = new Set<() => void>();
  private subscription: { unsubscribe: () => void } | undefined;
  /** Waits for the next update. */
  private timer: ReturnType<typeof setTimeout> | undefined;
  private isDrawing = false;
  private isOutdated = false;
  private isRevealing = false;
  private lastUpdateAt = -Infinity;
  private interval = UPDATE_INTERVAL_MS;

  constructor(private readonly agent: AbstractAgent) {}

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    if (!this.subscription) this.connect();
    return () => {
      this.listeners.delete(listener);
      if (this.listeners.size === 0) this.disconnect();
    };
  };

  readonly getMessages = (): Message[] => {
    if (!this.subscription) this.readAgent();
    return this.messages;
  };

  readonly getChanges = (): AgentChanges => {
    if (!this.subscription) this.readAgent();
    return this.changes;
  };

  private connect() {
    const onRunStatusChanged = () => {
      this.count("runStatus");
      this.update();
    };
    this.subscription = this.agent.subscribe({
      onMessagesChanged: () => this.requestUpdate(),
      onStateChanged: () => {
        this.hasNewState = true;
        this.requestUpdate();
      },
      onRunInitialized: onRunStatusChanged,
      onRunFinalized: onRunStatusChanged,
      onRunFailed: onRunStatusChanged,
    });
    this.readAgent();
  }

  private disconnect() {
    this.subscription?.unsubscribe();
    this.subscription = undefined;
    clearTimeout(this.timer);
    this.timer = undefined;
    this.isOutdated = false;
  }

  private count(part: keyof AgentChanges) {
    this.changes = { ...this.changes, [part]: this.changes[part] + 1 };
  }

  private requestUpdate() {
    this.isOutdated = true;
    // Only answers come in many small parts.
    if (!this.agent.isRunning) return this.update();
    // The end of the redraw requests what is still missing then.
    if (this.isDrawing || this.timer !== undefined) return;
    const delay = this.lastUpdateAt + this.interval - Date.now();
    if (delay <= 0) this.update();
    else this.timer = setTimeout(() => this.update(), delay);
  }

  private update() {
    clearTimeout(this.timer);
    this.timer = undefined;
    const startedAt = Date.now();
    this.isOutdated = false;
    this.readAgent(Math.min(startedAt - this.lastUpdateAt, this.interval));
    this.lastUpdateAt = startedAt;

    this.isDrawing = true;
    for (const listener of [...this.listeners]) listener();
    // React redraws in a microtask that a listener queued, so before this one.
    queueMicrotask(() => {
      this.isDrawing = false;
      if (!this.subscription) return;
      const duration = Date.now() - startedAt;
      this.interval = Math.max(UPDATE_INTERVAL_MS, duration * 2);
      if (this.isOutdated || this.isRevealing) this.requestUpdate();
    });
  }

  /** @param elapsed Without it, everything is shown. */
  private readAgent(elapsed?: number) {
    const messages = [...this.agent.messages];
    this.isRevealing = false;
    if (elapsed !== undefined && this.agent.isRunning) {
      this.holdBackNewText(messages, elapsed);
    }
    const isSame =
      messages.length === this.messages.length &&
      messages.every((message, index) => message === this.messages[index]);
    if (!isSame) {
      this.messages = messages;
      this.count("messages");
    }
    if (this.hasNewState) {
      this.hasNewState = false;
      this.count("state");
    }
  }

  private holdBackNewText(messages: Message[], elapsed: number) {
    const last = messages.at(-1);
    if (last?.role !== "assistant" && last?.role !== "reasoning") return;
    const { id, content } = last;
    if (typeof content !== "string") return;

    const shown = this.messages.filter((message) => message.id === id).at(-1);
    const from = typeof shown?.content === "string" ? shown.content.length : 0;
    const rest = content.length - from;
    const step = Math.max(
      elapsed * MIN_CHARACTERS_PER_MS,
      (rest * elapsed) / REVEAL_MS,
    );
    let end = from + Math.ceil(step);
    // An emoji is two units long. Half of one is shown as a broken character.
    if (/[\uD800-\uDBFF]/.test(content.charAt(end - 1))) end += 1;
    if (end >= content.length) return;
    this.isRevealing = true;
    messages[messages.length - 1] = { ...last, content: content.slice(0, end) };
  }
}

const stores = new WeakMap<AbstractAgent, AgentStore>();

/** One for each agent, so that everything on the screen changes together. */
export function agentStoreOf(agent: AbstractAgent): AgentStore {
  let store = stores.get(agent);
  if (!store) {
    store = new AgentStore(agent);
    stores.set(agent, store);
  }
  return store;
}
