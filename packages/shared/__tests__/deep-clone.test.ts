import { deepClone } from "../deep-clone";
import { StateManager } from "../../core/core/state-manager";

describe.each(["native", "fallback"])("deepClone (%s)", (mode) => {
  beforeEach(() => {
    if (mode === "fallback") vi.stubGlobal("structuredClone", undefined);
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("copies JSON-like data, dates and undefined", () => {
    const value = {
      list: [1, "a", null, undefined, { deep: true }],
      date: new Date(5),
      missing: undefined,
      nested: { empty: {}, none: [] },
      nan: NaN,
    };
    const copy = deepClone(value);
    expect(copy).toStrictEqual(value);
    expect(copy).not.toBe(value);
    expect(copy.list).not.toBe(value.list);
    expect(copy.list[4]).not.toBe(value.list[4]);
    expect(copy.date).not.toBe(value.date);
    expect(copy.nested.empty).not.toBe(value.nested.empty);
  });

  it.each([undefined, null, 0, "text", true])("returns %j as is", (value) => {
    expect(deepClone(value)).toBe(value);
  });

  it("lets the state manager keep isolated snapshots", () => {
    const listeners: any[] = [];
    const manager = new StateManager({} as any);
    manager.subscribeToAgent({
      agentId: "a",
      subscribe: (s: any) => (listeners.push(s), { unsubscribe() {} }),
    } as any);
    const state = { items: [1] };
    listeners[0].onRunStartedEvent({
      event: { threadId: "t", runId: "r" },
      state,
    });
    state.items.push(2);
    const read = manager.getStateByRun("a", "t", "r")!;
    expect(read).toEqual({ items: [1] });
    read.items.push(3);
    expect(manager.getStateByRun("a", "t", "r")).toEqual({ items: [1] });
  });
});
