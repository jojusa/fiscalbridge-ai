import { describe, expect, it } from "vitest";
import {
  DEFAULT_CURRENCY_SCALES,
  DEFAULT_CURRENCY_TABLE,
  createCurrencyTable,
  isScale,
} from "./currency-table.js";

const INVALID = { ok: false, error: "CURRENCY_TABLE_INVALID" };

describe("default Currency_Table", () => {
  it("maps COP 2, USD 2, EUR 2, JPY 0, KWD 3", () => {
    expect(DEFAULT_CURRENCY_TABLE.scales).toEqual({ COP: 2, EUR: 2, JPY: 0, KWD: 3, USD: 2 });
    expect(DEFAULT_CURRENCY_TABLE.codes).toEqual(["COP", "EUR", "JPY", "KWD", "USD"]);
    expect(DEFAULT_CURRENCY_TABLE.scaleOf("JPY")).toEqual({ ok: true, value: 0 });
    expect(DEFAULT_CURRENCY_TABLE.scaleOf("KWD")).toEqual({ ok: true, value: 3 });
  });

  it("passes the factory validation", () => {
    const created = createCurrencyTable(DEFAULT_CURRENCY_SCALES);
    expect(created.ok && created.value.scales).toEqual(DEFAULT_CURRENCY_TABLE.scales);
  });

  it("reports unsupported codes, including prototype property names", () => {
    for (const code of ["GBP", "cop", "constructor", "__proto__", "toString", ""]) {
      expect(DEFAULT_CURRENCY_TABLE.has(code)).toBe(false);
      expect(DEFAULT_CURRENCY_TABLE.scaleOf(code)).toEqual({ ok: false, error: "CURRENCY_UNSUPPORTED" });
    }
  });

  it("is immutable", () => {
    expect(Object.isFrozen(DEFAULT_CURRENCY_TABLE)).toBe(true);
    expect(Object.isFrozen(DEFAULT_CURRENCY_TABLE.scales)).toBe(true);
    expect(Object.isFrozen(DEFAULT_CURRENCY_TABLE.codes)).toBe(true);
  });
});

describe("createCurrencyTable", () => {
  it("accepts every scale from 0 to 4 and sorts codes", () => {
    const created = createCurrencyTable({ USD: 2, BHD: 3, CLF: 4, MGA: 1, JPY: 0 });
    expect(created.ok).toBe(true);
    if (created.ok) {
      expect(created.value.codes).toEqual(["BHD", "CLF", "JPY", "MGA", "USD"]);
      expect(created.value.scaleOf("CLF")).toEqual({ ok: true, value: 4 });
    }
  });

  it("does not share state with its input", () => {
    const input: Record<string, number> = { USD: 2 };
    const created = createCurrencyTable(input);
    input.USD = 4;
    input.EUR = 2;
    expect(created.ok && created.value.scales).toEqual({ USD: 2 });
  });

  it.each([
    ["null", null],
    ["an array", [["USD", 2]]],
    ["a string", "USD"],
    ["an empty object", {}],
    ["a lowercase code", { usd: 2 }],
    ["a four-letter code", { USDT: 2 }],
    ["a negative scale", { USD: -1 }],
    ["a scale above 4", { USD: 5 }],
    ["a fractional scale", { USD: 2.5 }],
    ["a string scale", { USD: "2" }],
    ["a bigint scale", { USD: 2n }],
    ["NaN", { USD: Number.NaN }],
  ])("rejects %s with CURRENCY_TABLE_INVALID", (_label, input) => {
    expect(createCurrencyTable(input)).toStrictEqual(INVALID);
  });
});

describe("isScale", () => {
  it("accepts integers 0 to 4 only", () => {
    expect([0, 1, 2, 3, 4].every(isScale)).toBe(true);
    expect([-1, 5, 1.5, "2", 2n, null].some(isScale)).toBe(false);
  });
});
