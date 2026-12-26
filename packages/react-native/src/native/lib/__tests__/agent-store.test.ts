import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { AbstractAgent, AgentSubscriber, Message } from "../../../ag-ui";
import { agentStoreOf } from "../agent-store";

const question: Message = { id: "q", role: "user", content: "hi" };
const answer = (content: string): Message => ({
  id: "a",
  role: "assistant",
  content,
});

function setUp({ isRunning = true, drawMs = 0 } = {}) {
  const subscribers = new Set<AgentSubscriber>();
  const agent = {
    messages: [question],
    isRunning,
    subscribe(subscriber: AgentSubscriber) {
      subscribers.add(subscriber);
      return { unsubscribe: () => subscribers.delete(subscriber) };
    },
  };
  const send = (event: keyof AgentSubscriber) =>
    subscribers.forEach((subscriber) => (subscriber[event] as any)?.({}));
  const store = agentStoreOf(agent as unknown as AbstractAgent);
  const draws: string[] = [];
  const unsubscribe = store.subscribe(() => {
    draws.push(store.getMessages().at(-1)!.content as string);
    vi.setSystemTime(Date.now() + drawMs);
  });
  return {
    agent,
    store,
    draws,
    subscribers,
    unsubscribe,
    send,
    write(content: string) {
      agent.messages = [question, answer(content)];
      send("onMessagesChanged");
    },
    finish() {
      agent.isRunning = false;
      send("onRunFinalized");
    },
  };
}

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("agentStoreOf", () => {
  it("draws about 30 times per second, however fast the answer comes", async () => {
    const { write, draws } = setUp();
    let text = "";
    for (let index = 0; index < 500; index++) {
      write((text += "word "));
      await vi.advanceTimersByTimeAsync(2);
    }
    expect(draws.length).toBeLessThanOrEqual(34);
    expect(draws.length).toBeGreaterThanOrEqual(27);
  });

  it("leaves half of the time free on a phone that draws slowly", async () => {
    const { write, draws } = setUp({ drawMs: 50 });
    const startedAt = Date.now();
    let text = "";
    while (Date.now() - startedAt < 1000) {
      write((text += "word "));
      await vi.advanceTimersByTimeAsync(2);
    }
    expect(draws.length * 50).toBeLessThanOrEqual(550);
    expect(draws.length).toBeGreaterThanOrEqual(8);
  });

  it("shows a burst of text evenly, and all of it soon", async () => {
    const { write, draws } = setUp();
    const text = "x".repeat(400);
    write(text);
    await vi.advanceTimersByTimeAsync(1000);
    expect(draws.at(-1)).toBe(text);
    const steps = draws.map((draw, i) => draw.length - (draws[i - 1] ?? "").length);
    expect(Math.max(...steps)).toBeLessThan(80);
    expect(draws.length).toBeGreaterThan(10);
  });

  it("never shows half an emoji", async () => {
    const { write, draws } = setUp();
    write("😀".repeat(100));
    await vi.advanceTimersByTimeAsync(1000);
    for (const draw of draws) expect(draw.length % 2).toBe(0);
  });

  it("shows everything as soon as the run ends", async () => {
    const { write, finish, store } = setUp();
    const text = "x".repeat(400);
    write(text);
    finish();
    expect(store.getMessages().at(-1)!.content).toBe(text);
  });

  it("shows a change outside of a run at once", async () => {
    const { write, draws } = setUp({ isRunning: false });
    write("one");
    write("one two");
    expect(draws).toEqual(["one", "one two"]);
  });

  it("does not write out again what was there before the screen", async () => {
    const { agent, store, unsubscribe } = setUp();
    unsubscribe();
    agent.messages = [question, answer("x".repeat(400))];
    store.subscribe(() => {});
    expect(store.getMessages().at(-1)!.content).toHaveLength(400);
  });

  it("keeps messages the same objects until they change", async () => {
    const { write, store, send } = setUp();
    write("one");
    await vi.advanceTimersByTimeAsync(100);
    const before = store.getMessages();
    send("onMessagesChanged");
    await vi.advanceTimersByTimeAsync(100);
    expect(store.getMessages()).toBe(before);
    write("one two");
    await vi.advanceTimersByTimeAsync(100);
    expect(store.getMessages()).not.toBe(before);
    expect(store.getMessages()[0]).toBe(before[0]);
  });

  it("sees messages that were added to the same array", async () => {
    const { agent, store, send } = setUp({ isRunning: false });
    agent.messages.push(answer("one"));
    send("onMessagesChanged");
    expect(store.getMessages()).toHaveLength(2);
  });

  it("stops listening and drawing with its last listener", async () => {
    const { write, unsubscribe, subscribers, draws } = setUp();
    write("x".repeat(400));
    unsubscribe();
    await vi.advanceTimersByTimeAsync(1000);
    expect(subscribers.size).toBe(0);
    expect(draws).toHaveLength(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
