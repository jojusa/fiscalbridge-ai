/**
 * Deep copy of contract data: plain objects, arrays and primitives (strings,
 * numbers, booleans, bigint Minor_Units, null, undefined). This package has no
 * DOM or Node.js typings, so `structuredClone` is not used. Contract values are
 * shallow trees (a run nests a few levels deep), so recursion is bounded.
 */
export function cloneData<T>(value: T): T {
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return value.map((item: unknown) => cloneData(item)) as T;
  const copy: Record<string, unknown> = {};
  for (const [key, item] of Object.entries(value)) copy[key] = cloneData(item);
  return copy as T;
}
