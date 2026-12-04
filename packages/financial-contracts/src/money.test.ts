import { describe, expect, it } from "vitest";
import { DEFAULT_CURRENCY_TABLE, type Scale } from "./currency-table.js";
import {
  MAX_DECIMAL_STRING_LENGTH,
  abs,
  add,
  cmp,
  formatMinorUnits,
  formatMoney,
  isZero,
  moneyOf,
  neg,
  parseDecimalString,
  sub,
  type Money,
} from "./money.js";

const cop = (minorUnits: bigint): Money => ({ minorUnits, currency: "COP", scale: 2 });
const usd = (minorUnits: bigint): Money => ({ minorUnits, currency: "USD", scale: 2 });

// 2^53 + 1 cannot be represented exactly as a JavaScript number.
const ABOVE_2_53 = 9_007_199_254_740_993n;

describe("Money arithmetic", () => {
  it("adds, subtracts, negates and takes absolute values exactly", () => {
    expect(add(cop(150n), cop(-50n))).toEqual({ ok: true, value: cop(100n) });
    expect(sub(cop(150n), cop(200n))).toEqual({ ok: true, value: cop(-50n) });
    expect(neg(cop(42n))).toEqual(cop(-42n));
    expect(neg(cop(0n))).toEqual(cop(0n));
    expect(abs(cop(-42n))).toEqual(cop(42n));
    expect(abs(cop(42n))).toEqual(cop(42n));
  });

  it("keeps values above 2^53 minor units exact", () => {
    expect(add(cop(ABOVE_2_53), cop(1n))).toEqual({ ok: true, value: cop(9_007_199_254_740_994n) });
    expect(sub(cop(ABOVE_2_53), cop(ABOVE_2_53 - 1n))).toEqual({ ok: true, value: cop(1n) });
  });

  it("compares within one currency", () => {
    expect(cmp(cop(1n), cop(2n))).toEqual({ ok: true, value: -1 });
    expect(cmp(cop(2n), cop(2n))).toEqual({ ok: true, value: 0 });
    expect(cmp(cop(ABOVE_2_53), cop(ABOVE_2_53 - 1n))).toEqual({ ok: true, value: 1 });
  });

  it("returns CURRENCY_MISMATCH and no value for different currency or scale", () => {
    const mismatch = { ok: false, error: "CURRENCY_MISMATCH" };
    const otherScale: Money = { minorUnits: 1n, currency: "COP", scale: 0 };
    for (const [a, b] of [
      [cop(1n), usd(1n)],
      [cop(1n), otherScale],
    ] as const) {
      expect(add(a, b)).toStrictEqual(mismatch);
      expect(sub(a, b)).toStrictEqual(mismatch);
      expect(cmp(a, b)).toStrictEqual(mismatch);
    }
  });

  it("detects zero", () => {
    expect(isZero(cop(0n))).toBe(true);
    expect(isZero(cop(-1n))).toBe(false);
  });

  it("builds Money with the Scale from the Currency_Table", () => {
    expect(moneyOf(DEFAULT_CURRENCY_TABLE, 5n, "KWD")).toEqual({
      ok: true,
      value: { minorUnits: 5n, currency: "KWD", scale: 3 },
    });
    expect(moneyOf(DEFAULT_CURRENCY_TABLE, 5n, "GBP")).toEqual({ ok: false, error: "CURRENCY_UNSUPPORTED" });
  });
});

describe("formatMinorUnits", () => {
  it.each([
    [1_234_567n, 2, "12345.67"],
    [-1_234_567n, 2, "-12345.67"],
    [5n, 2, "0.05"],
    [-5n, 2, "-0.05"],
    [0n, 2, "0.00"],
    [0n, 0, "0"],
    [-500n, 0, "-500"],
    [1_500n, 3, "1.500"],
    [7n, 4, "0.0007"],
    [ABOVE_2_53, 2, "90071992547409.93"],
    [-(10n ** 19n - 1n), 4, "-999999999999999.9999"],
  ] as const)("formats %s at scale %s as %s", (minor, scale, text) => {
    expect(formatMinorUnits(minor, scale)).toBe(text);
  });

  it("formats Money at its own scale", () => {
    expect(formatMoney({ minorUnits: -1n, currency: "KWD", scale: 3 })).toBe("-0.001");
  });
});

describe("parseDecimalString", () => {
  it.each([
    ["12345.67", 2, 1_234_567n],
    ["-12345.67", 2, -1_234_567n],
    ["1.5", 2, 150n],
    ["7", 2, 700n],
    ["-0.05", 2, -5n],
    ["0", 0, 0n],
    ["-0.00", 2, 0n],
    ["-500", 0, -500n],
    ["1.500", 3, 1_500n],
    ["90071992547409.93", 2, ABOVE_2_53],
  ] as const)("parses %s at scale %s as %s", (text, scale, minor) => {
    expect(parseDecimalString(text, scale)).toEqual({ ok: true, value: minor });
  });

  it.each(["", "-", "+1", " 1", "1 ", "1.", ".5", "1,5", "1.2.3", "1e3", "0x10", "--1", "1_000", "١٢"])(
    "rejects %j with AMOUNT_FORMAT_INVALID",
    (text) => {
      expect(parseDecimalString(text, 2)).toEqual({ ok: false, error: "AMOUNT_FORMAT_INVALID" });
    },
  );

  it("rejects more fractional digits than the scale", () => {
    expect(parseDecimalString("1.234", 2)).toEqual({ ok: false, error: "PRECISION_EXCEEDS_SCALE" });
    expect(parseDecimalString("1.0", 0)).toEqual({ ok: false, error: "PRECISION_EXCEEDS_SCALE" });
  });

  it("rejects text longer than the maximum length", () => {
    expect(parseDecimalString("9".repeat(MAX_DECIMAL_STRING_LENGTH), 0).ok).toBe(true);
    expect(parseDecimalString("9".repeat(MAX_DECIMAL_STRING_LENGTH + 1), 0)).toEqual({
      ok: false,
      error: "AMOUNT_OUT_OF_RANGE",
    });
  });

  it("inverts formatMinorUnits for every scale", () => {
    const values = [0n, 1n, -1n, 99n, -100n, ABOVE_2_53, -ABOVE_2_53, 10n ** 19n - 1n];
    for (const scale of [0, 1, 2, 3, 4] as const satisfies readonly Scale[]) {
      for (const minor of values) {
        expect(parseDecimalString(formatMinorUnits(minor, scale), scale)).toEqual({ ok: true, value: minor });
      }
    }
  });
});
