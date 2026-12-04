import { err, ok, type FormatProfile, type Result, type Scale } from "@fiscalbridge/financial-contracts";

/**
 * Format_Profile-aware amount parsing (Requirements 5.4, 5.15, 4.9 and the
 * Amount_Text_Limits glossary entry). Amounts are composed as bigint Minor_Units
 * from digit strings; no value passes through a JavaScript `number`.
 *
 * Accepted grammar, on the text after `String.prototype.trim()`:
 *
 *     amount   = [ "-" ] integer [ decimal digit { digit } ]
 *     integer  = digit { digit }                          (ungrouped)
 *              | group1 { thousands digit digit digit }   (grouped, only when a thousands separator is configured)
 *     group1   = digit [ digit [ digit ] ]
 *     digit    = "0" … "9"                                (ASCII only)
 *
 * `decimal` and `thousands` are the configured separators. Any other character,
 * including `+`, the separator that is not configured, a currency symbol, an
 * exponent, a non-ASCII digit, or a space when space is not the thousands
 * separator, makes the text `AMOUNT_FORMAT_INVALID`. So `1.234` with decimal `,`
 * and no thousands separator is invalid, and so is `1,23` with thousands `,`
 * (the group after the separator must have exactly 3 digits).
 *
 * Errors, checked in the table order of Requirement 5.7 so that a text that
 * breaks several rules always yields the same code (Requirement 5.21):
 * 1. `AMOUNT_FORMAT_INVALID`: the text does not match the grammar.
 * 2. `AMOUNT_OUT_OF_RANGE`: more than 40 characters after trimming, or more
 *    than 15 significant integer digits (leading zeros are not significant).
 * 3. `PRECISION_EXCEEDS_SCALE`: more fractional digits than the currency Scale.
 *
 * The grammar check is one linear pass without regular expressions, so its
 * cost is bounded by the cell length, and bigint construction only ever sees
 * at most 15 + Scale digits. A zero result is returned as `0n` (also for `-0`);
 * the caller maps it to `AMOUNT_ZERO`. `negative` reports a leading `-` so the
 * caller can report `NEGATIVE_IN_ABSOLUTE_COLUMN` for debit, credit and
 * Absolute_With_Type amount columns. Never throws.
 */

/** Longest accepted amount text after trimming. One more character is `AMOUNT_OUT_OF_RANGE`. */
export const MAX_AMOUNT_TEXT_LENGTH = 40;

/** Most significant integer digits accepted (absolute value at most 999,999,999,999,999 major units plus fraction). */
export const MAX_INTEGER_DIGITS = 15;

export type AmountErrorCode = "AMOUNT_FORMAT_INVALID" | "AMOUNT_OUT_OF_RANGE" | "PRECISION_EXCEEDS_SCALE" | "FORMAT_PROFILE_INVALID";

/** The separators of a Format_Profile that amount parsing uses. */
export type AmountFormat = Pick<FormatProfile, "decimal" | "thousands">;

export interface ParsedAmount {
  /** Signed Minor_Units at the requested Scale. `0n` for a zero amount. */
  readonly minorUnits: bigint;
  /** True when the trimmed text started with `-`, including `-0`. */
  readonly negative: boolean;
}

const DIGIT_0 = 0x30;
const DIGIT_9 = 0x39;

function isDigits(text: string): boolean {
  if (text.length === 0) return false;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < DIGIT_0 || code > DIGIT_9) return false;
  }
  return true;
}

/** Returns the integer digits without grouping, or `undefined` when the integer part breaks the grammar. */
function integerDigits(text: string, thousands: AmountFormat["thousands"]): string | undefined {
  if (thousands === "" || !text.includes(thousands)) return isDigits(text) ? text : undefined;
  const groups = text.split(thousands);
  const [first = "", ...rest] = groups;
  if (first.length > 3 || !isDigits(first)) return undefined;
  for (const group of rest) {
    if (group.length !== 3 || !isDigits(group)) return undefined;
  }
  return groups.join("");
}

function significantDigitCount(digits: string): number {
  let start = 0;
  while (start < digits.length && digits.charCodeAt(start) === DIGIT_0) start += 1;
  return digits.length - start;
}

/**
 * Parses an amount cell into signed Minor_Units at `scale` using only the
 * configured decimal and thousands separators (see module documentation).
 * Returns `FORMAT_PROFILE_INVALID` when the two separators are equal; the
 * importer checks the profile once per file with `checkFormatProfile`, so a
 * row never sees that code.
 */
export function parseAmount(text: string, format: AmountFormat, scale: Scale): Result<ParsedAmount, AmountErrorCode> {
  if (format.decimal === format.thousands) return err("FORMAT_PROFILE_INVALID");
  const trimmed = text.trim();
  const negative = trimmed.startsWith("-");
  const body = negative ? trimmed.slice(1) : trimmed;

  const decimalIndex = body.indexOf(format.decimal);
  const integerText = decimalIndex === -1 ? body : body.slice(0, decimalIndex);
  const fractionText = decimalIndex === -1 ? "" : body.slice(decimalIndex + 1);
  if (decimalIndex !== -1 && !isDigits(fractionText)) return err("AMOUNT_FORMAT_INVALID");
  const digits = integerDigits(integerText, format.thousands);
  if (digits === undefined) return err("AMOUNT_FORMAT_INVALID");

  if (trimmed.length > MAX_AMOUNT_TEXT_LENGTH) return err("AMOUNT_OUT_OF_RANGE");
  if (significantDigitCount(digits) > MAX_INTEGER_DIGITS) return err("AMOUNT_OUT_OF_RANGE");
  if (fractionText.length > scale) return err("PRECISION_EXCEEDS_SCALE");

  // At most 40 characters, so at most 40 digits reach BigInt; every one is ASCII 0-9.
  const magnitude = BigInt(digits + fractionText.padEnd(scale, "0"));
  return ok({ minorUnits: negative ? -magnitude : magnitude, negative });
}
