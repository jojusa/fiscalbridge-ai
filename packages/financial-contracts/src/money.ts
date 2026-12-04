import type { CurrencyCode, CurrencyLookupErrorCode, CurrencyTable, Scale } from "./currency-table.js";
import { err, ok, type Result } from "./result.js";

/**
 * Exact monetary amount: an arbitrary-precision integer count of Minor_Units
 * plus the Currency_Code and the Scale taken from the Currency_Table.
 * `1234567n` at Scale 2 represents 12345.67.
 *
 * Amounts are never held as a JavaScript `number` (Requirement 4.1, 4.9).
 */
export interface Money {
  readonly minorUnits: bigint;
  readonly currency: CurrencyCode;
  readonly scale: Scale;
}

export type MoneyErrorCode = "CURRENCY_MISMATCH";

/** Error codes of `parseDecimalString`. */
export type DecimalParseErrorCode = "AMOUNT_FORMAT_INVALID" | "AMOUNT_OUT_OF_RANGE" | "PRECISION_EXCEEDS_SCALE";

/** 10^scale for every Scale, so no number → bigint conversion is needed. */
const POW10: Readonly<Record<Scale, bigint>> = Object.freeze({ 0: 1n, 1: 10n, 2: 100n, 3: 1000n, 4: 10000n });

/**
 * Longest text accepted by `parseDecimalString`. Covers every PostgreSQL
 * NUMERIC(38,0) value with sign, separator and four fractional digits, and keeps
 * bigint construction bounded for adversarial input.
 */
export const MAX_DECIMAL_STRING_LENGTH = 64;

/** Canonical decimal grammar: optional `-`, one or more digits, optional `.` and one or more digits. */
const DECIMAL_STRING = /^(-?)(\d+)(?:\.(\d+))?$/;

/**
 * Builds Money with the Scale read from the Currency_Table (Requirement 4.6).
 * Returns `CURRENCY_UNSUPPORTED` when the currency is not in the table.
 */
export function moneyOf(
  table: CurrencyTable,
  minorUnits: bigint,
  currency: CurrencyCode,
): Result<Money, CurrencyLookupErrorCode> {
  const scale = table.scaleOf(currency);
  return scale.ok ? ok({ minorUnits, currency, scale: scale.value }) : scale;
}

/** True when both values have the same Currency_Code and the same Scale. */
export function sameCurrency(a: Money, b: Money): boolean {
  return a.currency === b.currency && a.scale === b.scale;
}

/** Exact sum. `CURRENCY_MISMATCH` and no value when Currency_Code or Scale differ. */
export function add(a: Money, b: Money): Result<Money, MoneyErrorCode> {
  if (!sameCurrency(a, b)) return err("CURRENCY_MISMATCH");
  return ok({ minorUnits: a.minorUnits + b.minorUnits, currency: a.currency, scale: a.scale });
}

/** Exact difference `a − b`. `CURRENCY_MISMATCH` and no value when Currency_Code or Scale differ. */
export function sub(a: Money, b: Money): Result<Money, MoneyErrorCode> {
  if (!sameCurrency(a, b)) return err("CURRENCY_MISMATCH");
  return ok({ minorUnits: a.minorUnits - b.minorUnits, currency: a.currency, scale: a.scale });
}

export function neg(a: Money): Money {
  return { minorUnits: -a.minorUnits, currency: a.currency, scale: a.scale };
}

export function abs(a: Money): Money {
  return a.minorUnits < 0n ? neg(a) : { minorUnits: a.minorUnits, currency: a.currency, scale: a.scale };
}

/** -1, 0 or 1 as `a` is less than, equal to or greater than `b`. `CURRENCY_MISMATCH` when Currency_Code or Scale differ. */
export function cmp(a: Money, b: Money): Result<-1 | 0 | 1, MoneyErrorCode> {
  if (!sameCurrency(a, b)) return err("CURRENCY_MISMATCH");
  return ok(a.minorUnits < b.minorUnits ? -1 : a.minorUnits > b.minorUnits ? 1 : 0);
}

export function isZero(a: Money): boolean {
  return a.minorUnits === 0n;
}

/**
 * Formats Minor_Units as a canonical decimal string at the given Scale, using
 * bigint division only: `-` for negative values, no leading zeros in the integer
 * part, exactly `scale` fractional digits, no thousands separator.
 * `formatMinorUnits(-1234567n, 2) === "-12345.67"`, `formatMinorUnits(5n, 0) === "5"`.
 */
export function formatMinorUnits(minorUnits: bigint, scale: Scale): string {
  const negative = minorUnits < 0n;
  const magnitude = negative ? -minorUnits : minorUnits;
  const sign = negative ? "-" : "";
  if (scale === 0) return `${sign}${magnitude.toString()}`;
  const factor = POW10[scale];
  const integerPart = (magnitude / factor).toString();
  const fractionPart = (magnitude % factor).toString().padStart(scale, "0");
  return `${sign}${integerPart}.${fractionPart}`;
}

/** Formats a Money value at its own Scale (see `formatMinorUnits`). */
export function formatMoney(a: Money): string {
  return formatMinorUnits(a.minorUnits, a.scale);
}

/**
 * Parses a decimal string into signed Minor_Units at the given Scale, using
 * bigint only. Inverse of `formatMinorUnits`.
 *
 * Grammar: optional leading `-`, one or more ASCII digits, optionally `.`
 * followed by one or more ASCII digits. No `+`, whitespace, grouping or exponent.
 * Fewer fractional digits than the Scale are zero-padded (`"1.5"` at Scale 2 is `150n`).
 *
 * Errors: `AMOUNT_FORMAT_INVALID` (grammar), `AMOUNT_OUT_OF_RANGE` (longer than
 * `MAX_DECIMAL_STRING_LENGTH`), `PRECISION_EXCEEDS_SCALE` (more fractional digits
 * than the Scale). Format_Profile-aware parsing of CSV cells is the importer's job.
 */
export function parseDecimalString(text: string, scale: Scale): Result<bigint, DecimalParseErrorCode> {
  if (text.length > MAX_DECIMAL_STRING_LENGTH) return err("AMOUNT_OUT_OF_RANGE");
  const match = DECIMAL_STRING.exec(text);
  if (match === null) return err("AMOUNT_FORMAT_INVALID");
  const [, sign = "", integerDigits = "", fractionDigits = ""] = match;
  if (fractionDigits.length > scale) return err("PRECISION_EXCEEDS_SCALE");
  const fraction = fractionDigits.padEnd(scale, "0");
  const magnitude = BigInt(integerDigits) * POW10[scale] + (fraction === "" ? 0n : BigInt(fraction));
  return ok(sign === "-" ? -magnitude : magnitude);
}
