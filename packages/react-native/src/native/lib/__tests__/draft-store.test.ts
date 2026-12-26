import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DraftStore, type AjoraStorage } from "../draft-store";

const photo = {
  id: "p",
  uri: "file:///p.jpg",
  displayName: "p.jpg",
  mimeType: "image/jpeg",
  type: "image" as const,
  uploadState: "uploaded" as const,
  remoteUrl: "https://cdn.example/p.jpg",
};

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    getItem: vi.fn(async (key: string) => values.get(key) ?? null),
    setItem: vi.fn(async (key: string, value: string) => {
      values.set(key, value);
    }),
    removeItem: vi.fn(async (key: string) => void values.delete(key)),
  } satisfies AjoraStorage & { values: Map<string, string> };
}

const open = async (storage: AjoraStorage, onError?: (e: unknown) => void) => {
  const store = new DraftStore(storage, "ajora", onError);
  await store.load();
  return store;
};

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

describe("DraftStore", () => {
  it("keeps the draft of each thread when the app is closed", async () => {
    const storage = memoryStorage();
    const store = await open(storage);
    store.setText("thread:1", "one");
    store.setText("thread:2", "two");
    store.setAttachments("thread:2", [photo]);
    await store.flush();

    const next = await open(storage);
    expect(next.get("thread:1")).toMatchObject({ text: "one", attachments: [] });
    expect(next.get("thread:2")).toMatchObject({
      text: "two",
      attachments: [photo],
    });
    expect(next.get("thread:3").text).toBe("");
  });

  it("writes a while after typing, not with every key", async () => {
    const storage = memoryStorage();
    const store = await open(storage);
    for (const text of ["h", "he", "hey"]) store.setText("thread:1", text);
    expect(storage.setItem).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(300);
    expect(storage.setItem).toHaveBeenCalledTimes(1);
    expect(storage.values.get("ajora")).toContain('"hey"');
  });

  it("leaves nothing behind once everything is sent", async () => {
    const storage = memoryStorage();
    const store = await open(storage);
    const id = store.send("thread:1", "1", { text: "hi", attachments: [] });
    await vi.advanceTimersByTimeAsync(0);
    expect(storage.values.get("ajora")).toContain('"hi"');
    store.confirm(new Set([id]));
    await store.flush();
    expect(storage.values.size).toBe(0);
  });

  it("writes one state after the other", async () => {
    const storage = memoryStorage();
    const written: (() => void)[] = [];
    storage.setItem.mockImplementation(async (key, value) => {
      await new Promise<void>((resolve) => written.push(resolve));
      storage.values.set(key, value);
    });
    const store = await open(storage);
    store.setText("thread:1", "old");
    void store.flush();
    store.setText("thread:1", "new");
    const done = store.flush();
    await vi.advanceTimersByTimeAsync(0);
    expect(written).toHaveLength(1);
    written[0]!();
    await vi.advanceTimersByTimeAsync(0);
    written[1]!();
    await done;
    expect(storage.values.get("ajora")).toContain('"new"');
  });

  it("gives a message back that was being sent, with what was typed since", async () => {
    const storage = memoryStorage();
    const store = await open(storage);
    const id = store.send("thread:1", "1", { text: "first", attachments: [photo] });
    expect(store.getUncertain("thread:1")).toEqual([]);
    store.setText("thread:1", "second");
    await store.flush();

    const next = await open(storage);
    expect(next.getUncertain("thread:1")).toMatchObject([
      { id, threadId: "1" },
    ]);
    next.takeBack("thread:1", id);
    expect(next.get("thread:1")).toMatchObject({
      text: "first\n\nsecond",
      attachments: [photo],
    });
    expect(next.getUncertain("thread:1")).toEqual([]);
  });

  it("does not forget one message for the next", async () => {
    const storage = memoryStorage();
    const store = await open(storage);
    const send = (text: string) =>
      store.send("thread:1", "1", { text, attachments: [] });
    const [first, second, third] = [send("1"), send("2"), send("3")];
    store.confirm(new Set([second]));
    await store.flush();

    const next = await open(storage);
    expect(next.getUncertain("thread:1").map(({ id }) => id)).toEqual([
      first,
      third,
    ]);
    next.takeBack("thread:1", third);
    next.takeBack("thread:1", first);
    expect(next.get("thread:1").text).toBe("1\n\n3");
  });

  it("sends the same message under the same id, another one under its own", async () => {
    const store = await open(memoryStorage());
    const content = { text: "hi", attachments: [] };
    const id = store.send("thread:1", "1", content);
    store.takeBack("thread:1", id);
    expect(store.send("thread:1", "1", content)).toBe(id);
    store.takeBack("thread:1", id);
    store.setText("thread:1", "hi there");
    expect(store.send("thread:1", "1", content)).not.toBe(id);
  });

  it("keeps what is typed while the stored drafts are still loading", async () => {
    const storage = memoryStorage();
    const before = await open(storage);
    before.setText("thread:1", "stored");
    before.setText("thread:2", "stored");
    await before.flush();

    const store = new DraftStore(storage);
    const loading = store.load();
    store.setText("thread:1", "typed");
    await loading;
    expect(store.get("thread:1").text).toBe("typed");
    expect(store.get("thread:2").text).toBe("stored");
  });

  it("keeps the 50 threads that changed last", async () => {
    const store = await open(memoryStorage());
    for (let i = 0; i < 50; i++) store.setText(`thread:${i}`, "x");
    store.setText("thread:0", "y");
    store.setText("thread:50", "x");
    expect(store.get("thread:0").text).toBe("y");
    expect(store.get("thread:1").text).toBe("");
  });

  it("goes on without a storage that fails or holds something else", async () => {
    const onError = vi.fn();
    const store = await open(memoryStorage({ ajora: '{"version":7}' }), onError);
    expect(onError).toHaveBeenCalledTimes(1);
    store.setText("thread:1", "hi");
    expect(store.get("thread:1").text).toBe("hi");

    const full = memoryStorage();
    full.setItem.mockRejectedValue(new Error("disk full"));
    const other = await open(full, onError);
    other.setText("thread:1", "hi");
    await other.flush();
    expect(onError).toHaveBeenCalledTimes(2);
  });
});
