import { z } from "zod";
import { CURRENCY_CODE_PATTERN, SCALES } from "../currency-table.js";
import type { Money } from "../money.js";
import { coded, codedError } from "./issue.js";

/** Version of every top-level contract produced by this package (Requirement 3.2). */
export const CONTRACT_VERSION = 1 as const;
export type ContractVersion = typeof CONTRACT_VERSION;

/**
 * `contractVersion` field of a top-level contract. Any declared value other than
 * `CONTRACT_VERSION` is reported as `UNSUPPORTED_CONTRACT_VERSION` (Requirement 3.4).
 */
export const ContractVersionSchema = z.literal(
  CONTRACT_VERSION,
  codedError("UNSUPPORTED_CONTRACT_VERSION", `Only contractVersion ${String(CONTRACT_VERSION)} is supported`),
);

// ---------------------------------------------------------------- currency and money

/** ISO 4217 alphabetic code shape. Membership in the Currency_Table is checked by the consumer. */
export const CurrencyCodeSchema = z
  .string(codedError("CURRENCY_CODE_INVALID", "Currency code must be a string"))
  .regex(CURRENCY_CODE_PATTERN, { error: coded("CURRENCY_CODE_INVALID", "Currency code must be three uppercase letters") });

export const ScaleSchema = z.literal(SCALES, codedError("SCALE_INVALID", "Scale must be an integer from 0 to 4"));

/**
 * Longest Minor_Units text: an optional sign plus 38 digits, which is the range of
 * PostgreSQL NUMERIC(38,0). Amount_Text_Limits keep single amounts below 10^19;
 * the extra room covers aggregates.
 */
export const MAX_MINOR_UNITS_DIGITS = 38;
const MINOR_UNITS_LIMIT = 10n ** 38n;

/** Canonical base-10 integer: optional `-`, no leading zeros, no `-0`, 1 to 38 digits. */
export const MINOR_UNITS_TEXT_PATTERN = /^(?:0|-?[1-9]\d{0,37})$/;

function minorUnitsText() {
  return z
    .string({
      error: (issue) =>
        issue.input === undefined
          ? undefined
          : typeof issue.input === "number"
            ? coded("MINOR_UNITS_NOT_STRING", "Minor units must be a base-10 integer string, not a JSON number")
            : coded("MINOR_UNITS_INVALID", "Minor units must be a base-10 integer string"),
    })
    .regex(MINOR_UNITS_TEXT_PATTERN, {
      error: coded("MINOR_UNITS_INVALID", "Minor units must be a canonical base-10 integer of at most 38 digits"),
    });
}

function minorUnitsCodec(output: z.ZodBigInt) {
  return z.codec(minorUnitsText(), output, {
    // The input pattern has already been checked, so BigInt cannot throw here.
    decode: (text) => BigInt(text),
    encode: (value) => value.toString(),
  });
}

const minorUnitsRange = () =>
  z
    .bigint(codedError("MINOR_UNITS_INVALID", "Minor units must be a bigint"))
    .min(-MINOR_UNITS_LIMIT + 1n, { error: coded("MINOR_UNITS_INVALID", "Minor units exceed 38 digits") })
    .max(MINOR_UNITS_LIMIT - 1n, { error: coded("MINOR_UNITS_INVALID", "Minor units exceed 38 digits") });

/**
 * Minor_Units codec: base-10 string in JSON, `bigint` in memory (Requirement 4.2).
 * A JSON number is rejected with `MINOR_UNITS_NOT_STRING`.
 */
export const MinorUnitsCodec = minorUnitsCodec(minorUnitsRange());

/** Non-negative Minor_Units (Rule_Config limits). A negative value is `LIMIT_NEGATIVE`. */
export const NonNegativeMinorUnitsCodec = minorUnitsCodec(
  minorUnitsRange().min(0n, { error: coded("LIMIT_NEGATIVE", "Limit must not be negative") }),
);

/**
 * Money codec: `{ minorUnits: "<base-10 string>", currency, scale }` in JSON and
 * `Money` (bigint Minor_Units) in memory.
 */
export const MoneyCodec = z.strictObject({
  minorUnits: MinorUnitsCodec,
  currency: CurrencyCodeSchema,
  scale: ScaleSchema,
});
/** Alias of `MoneyCodec`, named like the other schemas. */
export const MoneySchema = MoneyCodec;
/** JSON form of Money. */
export type MoneyJson = z.input<typeof MoneyCodec>;

// The Money interface of money.ts and the codec output must stay interchangeable;
// this type fails to compile if they drift apart.
type MutuallyAssignable<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
type Expect<T extends true> = T;
export type MoneyCodecMatchesMoney = Expect<MutuallyAssignable<z.output<typeof MoneyCodec>, Money>>;

// ---------------------------------------------------------------- identifiers

/** Identifier grammar shared by Movement, Match, Anomaly, Run and record IDs. */
export const IDENTIFIER_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_.:-]{0,127}$/;

function identifier(code: string, label: string) {
  return z
    .string(codedError(code, `${label} must be a string`))
    .regex(IDENTIFIER_PATTERN, {
      error: coded(code, `${label} must be 1-128 characters of letters, digits, '_', '.', ':' or '-', starting with a letter or digit`),
    });
}

export const MovementIdSchema = identifier("MOVEMENT_ID_INVALID", "Movement_ID");
export const MatchIdSchema = identifier("MATCH_ID_INVALID", "Match ID");
export const AnomalyIdSchema = identifier("ANOMALY_ID_INVALID", "Anomaly ID");
export const RunIdSchema = identifier("RUN_ID_INVALID", "Run ID");

/** Account_Scope_ID of the reconciled bank account, for example `DEMO-ACC-001`. */
export const AccountScopeIdSchema = z
  .string(codedError("ACCOUNT_SCOPE_ID_INVALID", "Account_Scope_ID must be a string"))
  .regex(/^[A-Za-z0-9][A-Za-z0-9_.-]{0,63}$/, {
    error: coded("ACCOUNT_SCOPE_ID_INVALID", "Account_Scope_ID must be 1-64 letters, digits, '_', '.' or '-'"),
  });

/** Normalized_Reference: only A-Z and 0-9; empty when the reference is empty. */
export const NormalizedReferenceSchema = z
  .string(codedError("NORMALIZED_REFERENCE_INVALID", "Normalized_Reference must be a string"))
  .regex(/^[A-Z0-9]*$/, { error: coded("NORMALIZED_REFERENCE_INVALID", "Normalized_Reference may contain only A-Z and 0-9") });

/** Lowercase hex SHA-256 digest (file content hash, Demo_Session ID hash, Evidence_Hash). */
export const Sha256HexSchema = z
  .string(codedError("SHA256_HEX_INVALID", "Digest must be a string"))
  .regex(/^[0-9a-f]{64}$/, { error: coded("SHA256_HEX_INVALID", "Digest must be 64 lowercase hex characters") });

/** Client-supplied Idempotency_Key (UUID). */
export const IdempotencyKeySchema = z.uuid({ error: (issue) => (issue.input === undefined ? undefined : coded("IDEMPOTENCY_KEY_INVALID", "Idempotency_Key must be a UUID")) });

// ---------------------------------------------------------------- dates and timestamps

function isLeapYear(year: number): boolean {
  return (year % 4 === 0 && year % 100 !== 0) || year % 400 === 0;
}

const DAYS_IN_MONTH = [31, 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const;

/** True when year/month/day name a real Gregorian calendar day (year 1-9999). */
export function isRealCalendarDay(year: number, month: number, day: number): boolean {
  if (!Number.isInteger(year) || !Number.isInteger(month) || !Number.isInteger(day)) return false;
  if (year < 1 || year > 9999 || month < 1 || month > 12 || day < 1) return false;
  const days = month === 2 && isLeapYear(year) ? 29 : (DAYS_IN_MONTH[month - 1] ?? 0);
  return day <= days;
}

const ISO_DATE = /^(\d{4})-(\d{2})-(\d{2})$/;
const ISO_UTC_TIMESTAMP = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d{1,9})?Z$/;

function datePartsValid(match: RegExpExecArray): boolean {
  const [, y = "", m = "", d = ""] = match;
  return isRealCalendarDay(Number.parseInt(y, 10), Number.parseInt(m, 10), Number.parseInt(d, 10));
}

/** True when `text` is a `YYYY-MM-DD` string naming a real calendar day (rejects `2026-02-30`). */
export function isCalendarDate(text: string): boolean {
  const match = ISO_DATE.exec(text);
  return match !== null && datePartsValid(match);
}

/** True when `text` is an ISO 8601 UTC timestamp `YYYY-MM-DDTHH:MM:SS[.fraction]Z` with a real date and time. */
export function isUtcTimestamp(text: string): boolean {
  const match = ISO_UTC_TIMESTAMP.exec(text);
  if (match === null || !datePartsValid(match)) return false;
  const [, , , , hh = "", mm = "", ss = ""] = match;
  return Number.parseInt(hh, 10) <= 23 && Number.parseInt(mm, 10) <= 59 && Number.parseInt(ss, 10) <= 59;
}

/** Calendar date as `YYYY-MM-DD`, no time of day (Requirement 3.5). Invalid days are `DATE_INVALID`. */
export const CalendarDateSchema = z
  .string(codedError("DATE_INVALID", "Date must be a YYYY-MM-DD string"))
  .refine(isCalendarDate, { error: coded("DATE_INVALID", "Date must be a real calendar day in YYYY-MM-DD format") });

/** ISO 8601 UTC timestamp from the Clock_Port (Requirement 3.5). */
export const UtcTimestampSchema = z
  .string(codedError("TIMESTAMP_INVALID", "Timestamp must be a string"))
  .refine(isUtcTimestamp, { error: coded("TIMESTAMP_INVALID", "Timestamp must be ISO 8601 UTC, e.g. 2026-12-04T17:00:00.000Z") });

// ---------------------------------------------------------------- small numbers

/** Non-negative safe integer (counts, versions). Never used for amounts. */
export const CountSchema = z.int().min(0);
/** Positive safe integer (row numbers, rule and config versions). */
export const PositiveIntSchema = z.int().min(1);

/** Key of an Evidence `comparedFields` entry or a verified-fact field: a letter, then letters, digits, `_` or `.`. */
export const FIELD_KEY_PATTERN = /^[A-Za-z][A-Za-z0-9_.]{0,63}$/;
