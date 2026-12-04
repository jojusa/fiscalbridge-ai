/**
 * Feature: fiscalbridge-ai, Property 2: Money currency and scale guard
 *
 * For all pairs of Money values whose Currency_Code or Scale differ, addition,
 * subtraction and comparison return a CURRENCY_MISMATCH error and no result value.
 *
 * **Validates: Requirements 4.4**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { SCALES, type Scale } from "../../src/currency-table.js";
import { add, cmp, sub, type Money } from "../../src/money.js";

const PROPERTY_TAG = "Feature: fiscalbridge-ai, Property 2: Money currency and scale guard";

const TWO_POW_53 = 2n ** 53n;
const MAX_ABS_MINOR = 10n ** 19n;

/** Default Currency_Table codes plus arbitrary ISO-shaped codes. */
const currencyArb: fc.Arbitrary<string> = fc.oneof(
  fc.constantFrom("COP", "USD", "EUR", "JPY", "KWD"),
  fc.stringMatching(/^[A-Z]{3}$/),
);

const scaleArb: fc.Arbitrary<Scale> = fc.constantFrom(...SCALES);

/** Minor units across the Amount_Text_Limits range, biased to include values around and above 2^53. */
const minorUnitsArb: fc.Arbitrary<bigint> = fc.oneof(
  fc.bigInt({ min: -MAX_ABS_MINOR, max: MAX_ABS_MINOR }),
  fc.bigInt({ min: TWO_POW_53 - 2n, max: TWO_POW_53 + 1_000n }),
  fc.bigInt({ min: -(TWO_POW_53 + 1_000n), max: -(TWO_POW_53 - 2n) }),
  fc.constantFrom(0n, 1n, -1n),
);

const moneyArb: fc.Arbitrary<Money> = fc.record({
  minorUnits: minorUnitsArb,
  currency: currencyArb,
  scale: scaleArb,
});

/** Pairs with a different Currency_Code (Scale free). */
const differentCurrencyPairArb: fc.Arbitrary<[Money, Money]> = fc
  .tuple(moneyArb, moneyArb)
  .filter(([a, b]) => a.currency !== b.currency);

/** Pairs with the same Currency_Code and a different Scale. */
const differentScalePairArb: fc.Arbitrary<[Money, Money]> = fc
  .tuple(moneyArb, minorUnitsArb, scaleArb)
  .filter(([a, , scale]) => a.scale !== scale)
  .map(([a, minorUnits, scale]): [Money, Money] => [a, { minorUnits, currency: a.currency, scale }]);

/** Pairs with the same Currency_Code and the same Scale. */
const sameCurrencyPairArb: fc.Arbitrary<[Money, Money]> = fc
  .tuple(moneyArb, minorUnitsArb)
  .map(([a, minorUnits]): [Money, Money] => [a, { minorUnits, currency: a.currency, scale: a.scale }]);

const mismatchPairArb: fc.Arbitrary<[Money, Money]> = fc.oneof(differentCurrencyPairArb, differentScalePairArb);

/** Asserts the result is exactly the CURRENCY_MISMATCH error with no value. */
function expectMismatch(result: unknown): void {
  expect(result).toStrictEqual({ ok: false, error: "CURRENCY_MISMATCH" });
  expect(Object.hasOwn(result as object, "value")).toBe(false);
}

function snapshot(m: Money): Money {
  return { minorUnits: m.minorUnits, currency: m.currency, scale: m.scale };
}

describe(PROPERTY_TAG, () => {
  it("add, sub and cmp return CURRENCY_MISMATCH and no value when Currency_Code or Scale differ (both operand orders)", () => {
    fc.assert(
      fc.property(mismatchPairArb, ([a, b]) => {
        const beforeA = snapshot(a);
        const beforeB = snapshot(b);
        for (const [x, y] of [[a, b], [b, a]] as const) {
          expectMismatch(add(x, y));
          expectMismatch(sub(x, y));
          expectMismatch(cmp(x, y));
        }
        // Operands are never mutated by a rejected operation. Compare plain
        // copies: fc.record builds null-prototype objects.
        expect(snapshot(a)).toStrictEqual(beforeA);
        expect(snapshot(b)).toStrictEqual(beforeB);
      }),
      fcConfig,
    );
  });

  it("returns CURRENCY_MISMATCH for the same Currency_Code with a different Scale", () => {
    fc.assert(
      fc.property(differentScalePairArb, ([a, b]) => {
        expectMismatch(add(a, b));
        expectMismatch(sub(a, b));
        expectMismatch(cmp(a, b));
      }),
      fcConfig,
    );
  });

  it("returns CURRENCY_MISMATCH for a different Currency_Code even with the same Scale", () => {
    const sameScaleDifferentCurrencyArb = fc
      .tuple(moneyArb, currencyArb, minorUnitsArb)
      .filter(([a, currency]) => a.currency !== currency)
      .map(([a, currency, minorUnits]): [Money, Money] => [a, { minorUnits, currency, scale: a.scale }]);
    fc.assert(
      fc.property(sameScaleDifferentCurrencyArb, ([a, b]) => {
        expectMismatch(add(a, b));
        expectMismatch(sub(a, b));
        expectMismatch(cmp(a, b));
      }),
      fcConfig,
    );
  });

  it("succeeds with exact bigint results when Currency_Code and Scale are equal", () => {
    fc.assert(
      fc.property(sameCurrencyPairArb, ([a, b]) => {
        const expectedCmp = a.minorUnits < b.minorUnits ? -1 : a.minorUnits > b.minorUnits ? 1 : 0;
        expect(add(a, b)).toStrictEqual({
          ok: true,
          value: { minorUnits: a.minorUnits + b.minorUnits, currency: a.currency, scale: a.scale },
        });
        expect(sub(a, b)).toStrictEqual({
          ok: true,
          value: { minorUnits: a.minorUnits - b.minorUnits, currency: a.currency, scale: a.scale },
        });
        expect(cmp(a, b)).toStrictEqual({ ok: true, value: expectedCmp });
      }),
      fcConfig,
    );
  });
});
