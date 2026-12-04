/**
 * Helpers for the plain data the In_Memory_Adapter stores: validated contract
 * values made of plain objects, arrays, strings, safe-integer numbers, booleans,
 * `null`, `undefined` (absent optional fields) and `bigint` Minor_Units.
 *
 * All helpers are pure and deterministic. They recurse over the value; contract
 * schemas bound the nesting depth (about ten levels), so recursion is safe here.
 */

type PlainObject = Record<string, unknown>;

function isObject(value: unknown): value is PlainObject {
  return typeof value === "object" && value !== null;
}

/**
 * Deep copy of plain data. `bigint` and other primitives are copied by value.
 * Stored values and returned values are always copies, so a caller can never
 * mutate the adapter's state through a reference it holds.
 */
export function cloneData<T>(value: T): T {
  return cloneValue(value) as T;
}

function cloneValue(value: unknown): unknown {
  if (!isObject(value)) return value;
  if (Array.isArray(value)) return (value as readonly unknown[]).map(cloneValue);
  const copy: PlainObject = {};
  for (const key of Object.keys(value)) {
    const property = cloneValue(value[key]);
    if (key === "__proto__") {
      // Plain assignment would replace the prototype instead of creating a key.
      Object.defineProperty(copy, key, { value: property, enumerable: true, writable: true, configurable: true });
    } else {
      copy[key] = property;
    }
  }
  return copy;
}

/**
 * Structural equality of plain data. Object properties whose value is
 * `undefined` count as absent, like optional contract fields.
 */
export function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (!isObject(a) || !isObject(b)) return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    const left = a as readonly unknown[];
    const right = b as readonly unknown[];
    return left.every((element, index) => deepEqual(element, right[index]));
  }
  const keysA = Object.keys(a).filter((key) => a[key] !== undefined);
  const keysB = Object.keys(b).filter((key) => b[key] !== undefined);
  if (keysA.length !== keysB.length) return false;
  return keysA.every((key) => Object.hasOwn(b, key) && deepEqual(a[key], b[key]));
}

/** Number of UTF-8 bytes of `text`, computed without encoding it. */
export function utf8Length(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x80) bytes += 1;
    else if (unit < 0x800) bytes += 2;
    else if (unit >= 0xd800 && unit <= 0xdbff && index + 1 < text.length) {
      const next = text.charCodeAt(index + 1);
      if (next >= 0xdc00 && next <= 0xdfff) {
        bytes += 4;
        index += 1;
      } else {
        bytes += 3;
      }
    } else bytes += 3;
  }
  return bytes;
}

/**
 * Deterministic estimate of the stored size of a value: the UTF-8 byte length of
 * its JSON text, with `bigint` written as a quoted base-10 string (the contract
 * JSON form of Minor_Units) and `undefined` properties omitted. Escape sequences
 * are not counted. This is the unit of the stored-bytes Capacity_Limit; it
 * measures data volume, not exact heap usage.
 */
export function estimateBytes(value: unknown): number {
  switch (typeof value) {
    case "string":
      return utf8Length(value) + 2;
    case "bigint":
      return value.toString().length + 2;
    case "number":
      return String(value).length;
    case "boolean":
      return value ? 4 : 5;
    case "object": {
      if (value === null) return 4;
      if (Array.isArray(value)) {
        const elements = value as readonly unknown[];
        let total = 2 + Math.max(0, elements.length - 1);
        for (const element of elements) total += estimateBytes(element);
        return total;
      }
      const record = value as PlainObject;
      const keys = Object.keys(record).filter((key) => record[key] !== undefined);
      let total = 2 + Math.max(0, keys.length - 1);
      for (const key of keys) total += utf8Length(key) + 3 + estimateBytes(record[key]);
      return total;
    }
    default:
      return 0;
  }
}
