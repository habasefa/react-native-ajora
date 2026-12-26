type Fetch = (url: string, init: RequestInit) => Promise<Response>;

/** Looked for once, on the first request. */
let expoFetch: Fetch | null | undefined;

function findExpoFetch(): Fetch | null {
  const { navigator } = globalThis as { navigator?: { product?: string } };
  if (navigator?.product !== "ReactNative") return null;
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require("expo/fetch").fetch ?? null;
  } catch {
    return null;
  }
}

/**
 * `fetch` with a response body that can be read while it arrives. React
 * Native's own `fetch` has none, so there it is the one of Expo.
 */
export const streamingFetch: Fetch = (url, init) => {
  expoFetch ??= findExpoFetch();
  return (expoFetch ?? fetch)(url, init);
};
