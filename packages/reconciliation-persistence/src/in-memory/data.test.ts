import { describe, expect, it } from "vitest";
import { cloneData, deepEqual, estimateBytes, utf8Length } from "./data.js";
import { instantKey } from "./instant.js";

describe("estimateBytes", () => {
  it("equals the UTF-8 length of the JSON text for plain data", () => {
    const value = { b: [1, true, null, "x"], a: "ñ€😀", c: { d: false } };
    expect(estimateBytes(value)).toBe(utf8Length(JSON.stringify(value)));
    expect(utf8Length("ñ€😀")).toBe(2 + 3 + 4);
  });

  it("writes bigint as a quoted string and omits undefined properties", () => {
    expect(estimateBytes({ m: 2n ** 64n, skip: undefined })).toBe(JSON.stringify({ m: (2n ** 64n).toString() }).length);
  });
});

describe("cloneData and deepEqual", () => {
  it("copies deeply, keeps bigint exact and keeps a __proto__ key as data", () => {
    const original = JSON.parse('{"__proto__":{"x":"1"},"list":[{"n":"2"}]}') as Record<string, unknown>;
    const withBigint = { ...original, amount: 2n ** 60n };
    const copy = cloneData(withBigint);
    expect(copy).not.toBe(withBigint);
    expect(Object.getPrototypeOf(copy)).toBe(Object.prototype);
    expect(Object.keys(copy)).toEqual(Object.keys(withBigint));
    expect(deepEqual(copy, withBigint)).toBe(true);
    expect(deepEqual({ a: 1n }, { a: 2n })).toBe(false);
    expect(deepEqual({ a: 1, b: undefined }, { a: 1 })).toBe(true);
    expect(deepEqual([1, 2], [1, 2, 3])).toBe(false);
  });
});

describe("instantKey", () => {
  it("orders equal instants written with different precision as equal", () => {
    expect(instantKey("2026-01-01T00:00:00Z")).toBe(instantKey("2026-01-01T00:00:00.000000000Z"));
    expect((instantKey("2026-01-01T00:00:00.9Z") ?? "") < (instantKey("2026-01-01T00:00:01Z") ?? "")).toBe(true);
    expect(instantKey("2026-01-01T00:00:00+01:00")).toBeUndefined();
  });
});
