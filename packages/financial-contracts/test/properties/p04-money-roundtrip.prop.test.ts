/**
 * Feature: fiscalbridge-ai, Property 4: Money format/parse round-trip
 *
 * For all Money values, formatting to a decimal string at the value's Scale and
 * parsing that string returns an equal Money.
 *
 * **Validates: Requirements 4.8**
 */
import fc from "fast-check";
import { describe, expect, it } from "vitest";
import { fcConfig } from "../../../../test-support/fc-config.js";
import {
  DEFAULT_CURRENCY_SCALES,
  createCurrencyTable,
  type CurrencyTable,
} from "../../src/currency-table.js";
import { formatMoney, moneyOf, parseDecimalString, type Money } from "../../src/money.js";

const TWO_POW_53 = 2n ** 53n;

/**
 * Currency_Table covering every Scale 0–4: the defaults (JPY 0, COP/USD/EUR 2,
 * KWD 3) plus XTS (ISO 4217 test code) at Scale 1 and CLF at Scale 4.
 */
function buildTestTable(): CurrencyTable {
  const table = createCurrencyTable({ ...DEFAULT_CURRENCY_SCALES, XTS: 1, CLF: 4 });
  if (!table.ok) throw new Error(`test Currency_Table invalid: ${table.error}`);
  return table.value;
}

const TABLE = buildTestTable();

/** Currency codes weighted so Scale 0 (JPY) and Scale 3 (KWD) are drawn often. */
const currencyArb: fc.Arbitrary<string> = fc.oneof(
  { arbitrary: fc.constant("JPY"), weight: 3 },
  { arbitrary: fc.constant("KWD"), weight: 3 },
  { arbitrary: fc.constantFrom(...TABLE.codes), weight: 4 },
);

/** Magnitudes biased so that values above 2^53 Minor_Units are frequent. */
const magnitudeArb: fc.Arbitrary<bigint> = fc.oneof(
  { arbitrary: fc.bigInt({ min: 0n, max: 1_000_000n }), weight: 3 },
  { arbitrary: fc.bigInt({ min: TWO_POW_53 + 1n, max: 10n ** 19n }), weight: 4 },
  { arbitrary: fc.bigInt({ min: 10n ** 19n, max: 10n ** 38n - 1n }), weight: 2 },
  {
    arbitrary: fc.constantFrom(0n, 1n, TWO_POW_53 - 1n, TWO_POW_53, TWO_POW_53 + 1n, 10n ** 19n - 1n),
    weight: 2,
  },
);

const minorUnitsArb: fc.Arbitrary<bigint> = fc
  .tuple(magnitudeArb, fc.boolean())
  .map(([magnitude, negative]) => (negative ? -magnitude : magnitude));

const moneyArb: fc.Arbitrary<Money> = fc.tuple(minorUnitsArb, currencyArb).map(([minorUnits, currency]) => {
  const money = moneyOf(TABLE, minorUnits, currency);
  if (!money.ok) throw new Error(`currency ${currency} missing from test table`);
  return money.value;
});

describe("Feature: fiscalbridge-ai, Property 4: Money format/parse round-trip", () => {
  it("generator covers Scale 0 and Scale 3 with |minor units| above 2^53", () => {
    const sample = fc.sample(moneyArb, { seed: fcConfig.seed, numRuns: fcConfig.numRuns });
    const big = (m: Money): boolean => (m.minorUnits < 0n ? -m.minorUnits : m.minorUnits) > TWO_POW_53;
    expect(sample.some((m) => m.scale === 0 && big(m))).toBe(true);
    expect(sample.some((m) => m.scale === 3 && big(m))).toBe(true);
    expect(sample.some((m) => m.minorUnits < 0n)).toBe(true);
  });

  it("formatting at the value's Scale and parsing returns an equal Money", () => {
    fc.assert(
      fc.property(moneyArb, (money) => {
        const text = formatMoney(money);
        const parsed = parseDecimalString(text, money.scale);
        expect(parsed.ok).toBe(true);
        if (!parsed.ok) return;
        const roundTripped: Money = { minorUnits: parsed.value, currency: money.currency, scale: money.scale };
        expect(roundTripped).toStrictEqual(money);
      }),
      fcConfig,
    );
  });
});
