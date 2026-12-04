import { err, ok, type Result } from "./result.js";

/**
 * Number of fractional decimal digits of a currency (Glossary: Scale).
 * A small configuration integer, never an amount.
 */
export type Scale = 0 | 1 | 2 | 3 | 4;

/** Every supported Scale, ascending. */
export const SCALES: readonly Scale[] = Object.freeze([0, 1, 2, 3, 4] as const);

/** ISO 4217 three-letter alphabetic code. Supported codes are the keys of the Currency_Table. */
export type CurrencyCode = string;

/** Shape of an ISO 4217 alphabetic code: exactly three uppercase ASCII letters. */
export const CURRENCY_CODE_PATTERN = /^[A-Z]{3}$/;

export type CurrencyTableErrorCode = "CURRENCY_TABLE_INVALID";
export type CurrencyLookupErrorCode = "CURRENCY_UNSUPPORTED";

export function isScale(value: unknown): value is Scale {
  return typeof value === "number" && (SCALES as readonly number[]).includes(value);
}

export function isCurrencyCodeFormat(value: unknown): value is CurrencyCode {
  return typeof value === "string" && CURRENCY_CODE_PATTERN.test(value);
}

/**
 * Immutable mapping from each supported Currency_Code to its Scale.
 *
 * Built once per process by the composition root through `createCurrencyTable`
 * (validated at that point) and shared by every import and Reconciliation_Run,
 * so imported Money and Rule_Config limits always agree on one Scale per currency
 * (Requirement 4.6).
 */
export interface CurrencyTable {
  /** Supported codes in ascending order. */
  readonly codes: readonly CurrencyCode[];
  /** Frozen `code → Scale` record with keys in ascending order. */
  readonly scales: Readonly<Record<CurrencyCode, Scale>>;
  has(code: string): boolean;
  /** The Scale of `code`, or `CURRENCY_UNSUPPORTED` when the code is not in the table. */
  scaleOf(code: string): Result<Scale, CurrencyLookupErrorCode>;
}

/** Default Currency_Table: COP 2, USD 2, EUR 2, JPY 0, KWD 3. */
export const DEFAULT_CURRENCY_SCALES: Readonly<Record<CurrencyCode, Scale>> = Object.freeze({
  COP: 2,
  USD: 2,
  EUR: 2,
  JPY: 0,
  KWD: 3,
});

function buildTable(entries: readonly (readonly [CurrencyCode, Scale])[]): CurrencyTable {
  const sorted = [...entries].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const byCode = new Map<CurrencyCode, Scale>(sorted);
  const codes = Object.freeze(sorted.map(([code]) => code));
  const scales = Object.freeze(Object.fromEntries(sorted) as Record<CurrencyCode, Scale>);
  return Object.freeze({
    codes,
    scales,
    has: (code: string) => byCode.has(code),
    scaleOf: (code: string): Result<Scale, CurrencyLookupErrorCode> => {
      const scale = byCode.get(code);
      return scale === undefined ? err("CURRENCY_UNSUPPORTED") : ok(scale);
    },
  });
}

/**
 * Validates a `code → Scale` configuration and returns an immutable CurrencyTable.
 *
 * Returns `CURRENCY_TABLE_INVALID` when the input is not a plain object, is empty,
 * has a key that is not three uppercase ASCII letters, or has a Scale that is not
 * an integer from 0 to 4.
 */
export function createCurrencyTable(input: unknown): Result<CurrencyTable, CurrencyTableErrorCode> {
  if (typeof input !== "object" || input === null || Array.isArray(input)) {
    return err("CURRENCY_TABLE_INVALID");
  }
  const entries: [CurrencyCode, Scale][] = [];
  for (const [code, scale] of Object.entries(input)) {
    if (!isCurrencyCodeFormat(code) || !isScale(scale)) {
      return err("CURRENCY_TABLE_INVALID");
    }
    entries.push([code, scale]);
  }
  if (entries.length === 0) {
    return err("CURRENCY_TABLE_INVALID");
  }
  return ok(buildTable(entries));
}

/** The default Currency_Table, built from `DEFAULT_CURRENCY_SCALES`. */
export const DEFAULT_CURRENCY_TABLE: CurrencyTable = buildTable(Object.entries(DEFAULT_CURRENCY_SCALES));
