/**
 * Exact comparison of ISO 8601 UTC timestamps as instants, without `Date`.
 *
 * Contract timestamps (`UtcTimestampSchema`) are `YYYY-MM-DDTHH:MM:SS[.fraction]Z`
 * with 1 to 9 fractional digits. Two equal instants may be written with a
 * different number of fractional digits (`...:00Z` and `...:00.000Z`), so plain
 * string comparison is not enough. The sort key below pads the fraction to 9
 * digits; the fixed-width prefix then sorts lexicographically in time order.
 */

const UTC_TIMESTAMP = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?Z$/;

/** Sort key whose string order equals time order, or `undefined` for a non-UTC timestamp. */
export function instantKey(timestamp: string): string | undefined {
  const match = UTC_TIMESTAMP.exec(timestamp);
  if (match === null) return undefined;
  const [, seconds = "", fraction = ""] = match;
  return `${seconds}.${fraction.padEnd(9, "0")}`;
}

/** Orders two instant keys: negative, zero or positive. */
export function compareKeys(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
