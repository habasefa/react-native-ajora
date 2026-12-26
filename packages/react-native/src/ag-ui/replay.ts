import { EventType, type BaseEvent } from "@ag-ui/client";

const DELTA_EVENTS: ReadonlySet<string> = new Set([
  EventType.TEXT_MESSAGE_CONTENT,
  EventType.TOOL_CALL_ARGS,
  EventType.REASONING_MESSAGE_CONTENT,
  "THINKING_TEXT_MESSAGE_CONTENT",
]);

const keyOf = ({ type, messageId, toolCallId }: BaseEvent) =>
  [type, messageId, toolCallId].join();

/**
 * A place in the events of a run. Neighbouring deltas of one message count as
 * one event plus the characters in it, because a server joins them when it
 * sends a run again.
 */
class Position {
  index = -1;
  characters = 0;
  key = "";

  /** Moves past `event` and returns where in the joined event it began. */
  advance(event: BaseEvent): number {
    const key = keyOf(event);
    const isDelta = DELTA_EVENTS.has(event.type);
    const isJoined = isDelta && key === this.key;
    const start = isJoined ? this.characters : 0;
    if (!isJoined) this.index += 1;
    this.key = key;
    this.characters = isDelta ? start + String(event.delta).length : 0;
    return start;
  }
}

/** What a client has received of a run, to go on from there in a replay. */
export class ReceivedEvents {
  private readonly position = new Position();

  add(event: BaseEvent): void {
    this.position.advance(event);
  }

  /**
   * For one replay: takes its events from the first one on, and returns what is
   * new of each, or null. Throws if this is not a replay of the same events.
   */
  replay(): (event: BaseEvent) => BaseEvent | null {
    const received = this.position;
    const replayed = new Position();
    return (event) => {
      const start = replayed.advance(event);
      if (replayed.index < received.index) return null;
      if (replayed.index > received.index) {
        this.add(event);
        return event;
      }
      if (replayed.key !== received.key) {
        throw new Error("The server sent other events than before");
      }
      if (replayed.characters <= received.characters) return null;
      const delta = String(event.delta).slice(received.characters - start);
      const rest = { ...event, delta };
      this.add(rest);
      return rest;
    };
  }
}

/** What each event opens, and the event that closes it again. */
const CLOSED_BY: Partial<Record<string, EventType>> = {
  [EventType.STEP_STARTED]: EventType.STEP_FINISHED,
  [EventType.TEXT_MESSAGE_START]: EventType.TEXT_MESSAGE_END,
  [EventType.TOOL_CALL_START]: EventType.TOOL_CALL_END,
  [EventType.REASONING_START]: EventType.REASONING_END,
  [EventType.REASONING_MESSAGE_START]: EventType.REASONING_MESSAGE_END,
  [EventType.SUBAGENT_STARTED]: EventType.SUBAGENT_FINISHED,
};

/** AG-UI accepts the end of a run only once all of its parts have ended. */
export class OpenParts {
  /** Messages that the run has sent anything of. */
  readonly messageIds = new Set<string>();
  private readonly closing = new Map<string, BaseEvent>();

  add(event: BaseEvent): void {
    for (const id of [event.messageId, event.parentMessageId]) {
      if (typeof id === "string") this.messageIds.add(id);
    }
    const type = CLOSED_BY[event.type];
    if (!type) {
      this.closing.delete(partKey(event.type, event));
      return;
    }
    const { messageId, toolCallId, stepName, subagentRunId } = event;
    const ids = { messageId, toolCallId, stepName, subagentRunId };
    this.closing.set(partKey(type, event), {
      type,
      // AG-UI refuses fields that are there but empty.
      ...Object.fromEntries(Object.entries(ids).filter(([, id]) => id != null)),
    });
  }

  /** The events that close what is open, the last opened first. */
  close(): BaseEvent[] {
    return [...this.closing.values()].reverse();
  }
}

function partKey(closedBy: string, event: BaseEvent): string {
  const { messageId, toolCallId, stepName, subagentRunId } = event;
  // Two subagents can be in steps of the same name.
  const id = stepName
    ? [stepName, subagentRunId]
    : [messageId ?? toolCallId ?? subagentRunId];
  return [closedBy, ...id].join();
}
