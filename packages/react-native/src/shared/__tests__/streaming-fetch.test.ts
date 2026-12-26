import Module from "node:module";

/** The module looks for expo/fetch once, on its first request. */
async function load(product: string, expoFetch: unknown) {
  vi.resetModules();
  vi.stubGlobal("navigator", { product });
  vi.stubGlobal("fetch", vi.fn(async () => "fetch"));
  const loadModule = (Module as any)._load;
  vi.spyOn(Module as any, "_load").mockImplementation((...args: any[]) => {
    if (args[0] !== "expo/fetch") return loadModule(...args);
    if (!expoFetch) throw new Error("Cannot find module 'expo/fetch'");
    return { fetch: expoFetch };
  });
  return (await import("../streaming-fetch")).streamingFetch;
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it.each([
  ["Expo's fetch in React Native", "ReactNative", async () => "expo", "expo"],
  ["fetch in React Native without Expo", "ReactNative", undefined, "fetch"],
  ["fetch elsewhere", "Gecko", async () => "expo", "fetch"],
])("uses %s", async (_name, product, expoFetch, expected) => {
  const streamingFetch = await load(product, expoFetch);
  expect(await streamingFetch("https://x.test", {})).toBe(expected);
});
