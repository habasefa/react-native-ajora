const OPENABLE_SCHEMES = new Set(["http", "https", "mailto", "tel"]);

/**
 * Returns the URL to hand to the OS, or `undefined` when it must not be
 * opened. Links come from the model, and other schemes can launch apps or
 * reach local files. Control characters are dropped first because they can
 * split a scheme so that it reads differently here than in the OS.
 */
export function getOpenableUrl(url: string): string | undefined {
  // eslint-disable-next-line no-control-regex
  const cleaned = url.replace(/[\u0000-\u001F\u007F-\u009F]/g, "").trim();
  const scheme = /^([a-z][a-z0-9+.-]*):/i.exec(cleaned)?.[1].toLowerCase();
  return scheme && OPENABLE_SCHEMES.has(scheme) ? cleaned : undefined;
}
