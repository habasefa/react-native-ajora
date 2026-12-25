import { describe, expect, it } from "vitest";
import { EventType, type BaseEvent } from "@ag-ui/client";
import { ReplayLog } from "../replay-log";

const event = (type: EventType, fields: Record<string, unknown> = {}) =>
  ({ type, ...fields }) as unknown as BaseEvent;
const text = (delta: string, messageId = "m") =>
  event(EventType.TEXT_MESSAGE_CONTENT, { messageId, delta });
const args = (delta: string, toolCallId: string) =>
  event(EventType.TOOL_CALL_ARGS, { toolCallId, delta });

function read(log: ReplayLog) {
  const seen: BaseEvent[] = [];
  let ended = false;
  log.asObservable().subscribe({
    next: (value) => seen.push(value),
    complete: () => (ended = true),
  });
  return { seen, ended: () => ended };
}

describe("ReplayLog", () => {
  it("joins only neighbouring deltas of the same message or tool call", () => {
    const log = new ReplayLog();
    [
      text("a"),
      text("b"),
      text("c", "other"),
      args("{", "t1"),
      args("}", "t1"),
      args("{}", "t2"),
      text("d"),
    ].forEach((value) => log.next(value));

    expect(read(log).seen).toEqual([
      text("ab"),
      text("c", "other"),
      args("{}", "t1"),
      args("{}", "t2"),
      text("d"),
    ]);
  });

  it("hands over from replay to live without loss, repeats or shared state", () => {
    const log = new ReplayLog();
    const first = text("a");
    log.next(first);
    log.next(text("b"));
    const early = read(log);
    log.next(text("c"));
    const late = read(log);
    log.next(text("d"));
    log.complete();
    log.next(text("ignored"));

    expect(early.seen).toEqual([text("ab"), text("c"), text("d")]);
    expect(late.seen).toEqual([text("abc"), text("d")]);
    expect(first).toEqual(text("a"));
    expect(early.ended() && late.ended()).toBe(true);
    const after = read(log);
    expect(after.seen).toEqual([text("abcd")]);
    expect(after.ended()).toBe(true);
  });

  it("keeps a very long answer in a handful of events", () => {
    const log = new ReplayLog();
    log.next(event(EventType.TEXT_MESSAGE_START, { messageId: "m" }));
    for (let i = 0; i < 100_000; i += 1) log.next(text("x"));
    expect(read(log).seen).toHaveLength(2);
  });
});
