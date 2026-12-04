/**
 * Feature: fiscalbridge-ai, Property 3: Money arithmetic exactness
 *
 * For all Money values a, b, c of the same currency, (a + b) − b equals a,
 * a + b equals b + a, and (a + b) + c equals a + (b + c). Every result is exact
 * (bigint, no rounding) and keeps the operands' Currency_Code and Scale.
 *
 * **Validates: Requirements 4.3, 4.7**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fcConfig } from "../../../../test-support/fc-config.js";
import { DEFAULT_CURRENCY_TABLE, type CurrencyCode, type Scale } from "../../src/currency-table.js";
import { add, sub, type Money } from "../../src/money.js";
import type { Result } from "../../src/result.js";

const TWO_POW_53 = 2n ** 53n;
// Amount_Text_Limits: absolute Minor_Units stay below 10^(15+Scale) ≤ 10^19.
const MAX_ABS_MINOR_UNITS = 10n ** 19n;

/** Minor_Units mixing small values, values around ±2^53 and values up to ±10^19. */
const minorUnitsArb: fc.Arbitrary<bigint> = fc.oneof(
  fc.bigInt({ min: -1_000_000n, max: 1_000_000n }),
  fc.bigInt({ min: TWO_POW_53 - 1_000n, max: TWO_POW_53 + 1_000n }).chain((v) =>
    fc.constantFrom(v, -v),
  ),
  fc.bigInt({ min: TWO_POW_53 + 1n, max: MAX_ABS_MINOR_UNITS }).chain((v) => fc.constantFrom(v, -v)),
  fc.bigInt({ min: -MAX_ABS_MINOR_UNITS, max: MAX_ABS_MINOR_UNITS }),
);

/** A currency of the default Currency_Table together with its Scale. */
const currencyArb: fc.Arbitrary<{ currency: CurrencyCode; scale: Scale }> = fc
  .constantFrom(...DEFAULT_CURRENCY_TABLE.codes)
  .map((currency) => {
    const scale = DEFAULT_CURRENCY_TABLE.scaleOf(currency);
    if (!scale.ok) throw new Error(`Default Currency_Table lacks ${currency}`);
    return { currency, scale: scale.value };
  });

/** Three Money values sharing one Currency_Code and Scale. */
const sameCurrencyTripleArb = fc
  .tuple(currencyArb, minorUnitsArb, minorUnitsArb, minorUnitsArb)
  .map(([{ currency, scale }, x, y, z]) => {
    const money = (minorUnits: bigint): Money => ({ minorUnits, currency, scale });
    return { a: money(x), b: money(y), c: money(z) };
  });

function unwrap(result: Result<Money, string>): Money {
  if (!result.ok) throw new Error(`Unexpected ${result.error} for same-currency operands`);
  return result.value;
}

describe("Feature: fiscalbridge-ai, Property 3: Money arithmetic exactness", () => {
  it("(a + b) − b = a, a + b = b + a and (a + b) + c = a + (b + c), exactly", () => {
    fc.assert(
      fc.property(sameCurrencyTripleArb, ({ a, b, c }) => {
        const aPlusB = unwrap(add(a, b));

        // Exact result with no rounding, same Currency_Code and Scale.
        expect(aPlusB).toEqual({
          minorUnits: a.minorUnits + b.minorUnits,
          currency: a.currency,
          scale: a.scale,
        });

        // (a + b) − b = a
        expect(unwrap(sub(aPlusB, b))).toEqual(a);

        // a + b = b + a
        expect(unwrap(add(b, a))).toEqual(aPlusB);

        // (a + b) + c = a + (b + c)
        const left = unwrap(add(aPlusB, c));
        const right = unwrap(add(a, unwrap(add(b, c))));
        expect(left).toEqual(right);
        expect(left.minorUnits).toBe(a.minorUnits + b.minorUnits + c.minorUnits);
      }),
      fcConfig,
    );
  });
});
