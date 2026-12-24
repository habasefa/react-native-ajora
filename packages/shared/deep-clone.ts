/**
 * Deep copy of JSON-like data: primitives, plain objects, arrays and dates.
 * Unlike a JSON round trip it keeps `undefined`, `NaN` and `Date` values.
 *
 * Uses `structuredClone` where the engine has it; Hermes may not. The fallback
 * does not support circular references, `Map`, `Set`, typed arrays or class
 * instances.
 */
export function deepClone<T>(value: T): T {
  return typeof structuredClone === "function"
    ? structuredClone(value)
    : (cloneJsonLike(value) as T);
}

function cloneJsonLike(value: unknown): unknown {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map(cloneJsonLike);
  if (value instanceof Date) return new Date(value.getTime());
  return Object.fromEntries(
    Object.entries(value).map(([key, entry]) => [key, cloneJsonLike(entry)]),
  );
}
