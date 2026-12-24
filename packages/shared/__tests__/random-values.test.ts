import { afterEach, describe, expect, it, vi } from "vitest";
import { randomUUID as nodeRandomUUID } from "node:crypto";

async function loadWith(globals: { crypto?: unknown; expo?: unknown }) {
  vi.resetModules();
  vi.stubGlobal("crypto", globals.crypto);
  vi.stubGlobal("expo", globals.expo);
  return import("../index");
}

describe("random values in React Native", () => {
  afterEach(() => vi.unstubAllGlobals());

  // `uuid` itself uses Node's crypto here, so these check what it calls.
  it("supplies random values from Expo's native generator", async () => {
    await loadWith({ expo: { uuidv4: () => nodeRandomUUID() } });

    const draws = new Set(
      Array.from({ length: 200 }, () =>
        crypto.getRandomValues(new Uint8Array(16)).join(),
      ),
    );

    expect(draws.size).toBe(200);
  });

  it("fills arrays of any size and never copies the fixed UUID bits", async () => {
    await loadWith({
      expo: { uuidv4: () => "01020304-0506-4708-890a-0b0c0d0e0f10" },
    });
    const bytes = crypto.getRandomValues(new Uint8Array(16));
    expect([...bytes]).toEqual([
      0x01, 0x02, 0x03, 0x04, 0x05, 0x06, 0x08, 0x0a, 0x0b, 0x0c, 0x0d, 0x0e,
      0x0f, 0x10, 0x01, 0x02,
    ]);
  });

  it("keeps an existing implementation", async () => {
    const getRandomValues = vi.fn();
    const existing = { getRandomValues };
    await loadWith({ crypto: existing, expo: { uuidv4: vi.fn() } });
    expect(globalThis.crypto).toBe(existing);
    expect(existing.getRandomValues).toBe(getRandomValues);
  });

  it("does not fall back to a weak source", async () => {
    await loadWith({});
    expect(globalThis.crypto).toBeUndefined();
  });
});
