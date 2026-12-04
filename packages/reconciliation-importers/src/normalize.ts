import {
  DEFAULT_CURRENCY_TABLE,
  hashParts,
  ok,
  type ColumnMapping,
  type CurrencyCode,
  type CurrencyTable,
  type Direction,
  type ImportProfile,
  type Movement,
  type MovementSource,
  type Result,
  type RowError,
  type RowErrorCode,
  type Scale,
} from "@fiscalbridge/financial-contracts";
import type { CsvRow, ParsedCsv } from "./csv/parse.js";
import { parseAmount } from "./format/amount.js";
import { parseDate } from "./format/date.js";
import { checkFormatProfile } from "./format/format-profile.js";
import { checkColumnMapping, checkSignConvention, columnIndex, fieldsUsedBy, profileFingerprint, typeValueKey, type CanonicalField } from "./profile.js";

/**
 * Row normalization, sign conventions and Row_Errors (Requirements 5.6, 5.7,
 * 5.9, 5.16, 5.18, 5.21, 4.11; design §3.4, §3.11).
 *
 * `normalizeRows` turns the data rows of a parsed CSV into accepted movements
 * and Row_Errors. Every data row ends up either as exactly one accepted
 * movement or as a rejected row with at least one Row_Error, so
 * `movements.length + rejectedRows = rows.length` (financial invariant 4).
 *
 * Only the columns the Amount_Layout reads (`fieldsUsedBy`) are looked at, so a
 * mapped column that the layout ignores never changes a movement; this keeps
 * the profile fingerprint in Movement_IDs meaningful.
 *
 * ## Row_Error precedence (Requirement 5.21)
 *
 * - A row whose field count differs from the header gets only
 *   `COLUMN_COUNT_MISMATCH` (no column), and nothing else is checked.
 * - Otherwise each affected column gets at most one Row_Error: the first
 *   applicable condition of the Requirement 5.7 table. Errors of one row are
 *   listed in header column order; an error without a column (an unsupported
 *   default currency with no currency column) comes last.
 *
 * Conditions per column, in table order:
 *
 * | Column | Conditions |
 * |---|---|
 * | date | `REQUIRED_VALUE_MISSING` (blank), `DATE_INVALID` |
 * | amount, Signed_Column | `REQUIRED_VALUE_MISSING`, `AMOUNT_FORMAT_INVALID`, `AMOUNT_OUT_OF_RANGE`, `PRECISION_EXCEEDS_SCALE`, `AMOUNT_ZERO` |
 * | amount, Absolute_With_Type | as Signed_Column, then `NEGATIVE_IN_ABSOLUTE_COLUMN` |
 * | movement_type | `REQUIRED_VALUE_MISSING`, `UNKNOWN_MOVEMENT_TYPE` |
 * | debit, credit | per non-empty cell `AMOUNT_FORMAT_INVALID`, `AMOUNT_OUT_OF_RANGE`, `PRECISION_EXCEEDS_SCALE`; when both cells parse: `AMOUNT_ZERO`, `DEBIT_CREDIT_BOTH_FILLED`, `DEBIT_CREDIT_BOTH_EMPTY`, `NEGATIVE_IN_ABSOLUTE_COLUMN` |
 * | reference, description | `REQUIRED_VALUE_MISSING` on each mapped one when both are blank |
 * | currency | `CURRENCY_UNSUPPORTED` |
 * | external_id | `DUPLICATE_EXTERNAL_ID` |
 *
 * Decisions on cases the table leaves open:
 *
 * - **Filled cell (Requirement 5.16).** A debit or credit cell is filled when
 *   it is non-empty after trimming and its parsed value is non-zero. When
 *   neither cell is filled but at least one non-empty cell parses to zero, the
 *   normalized amount is zero, so `AMOUNT_ZERO` (earlier in the table) applies
 *   to each such cell instead of `DEBIT_CREDIT_BOTH_EMPTY`; the latter applies
 *   to both columns only when both cells are blank. Pair conditions record one
 *   Row_Error on each affected column (both columns for BOTH_FILLED and
 *   BOTH_EMPTY).
 * - **Negative values.** `NEGATIVE_IN_ABSOLUTE_COLUMN` means a value below
 *   zero; `-0` is zero, not negative. With both debit and credit filled,
 *   `DEBIT_CREDIT_BOTH_FILLED` comes first in table order.
 * - **Currency.** The currency cell (trimmed, upper-cased) when the currency
 *   column is mapped and the cell is non-blank, else the profile default
 *   currency. The Scale comes from the Currency_Table. When the currency is
 *   unsupported the Scale is unknown: amount cells are still checked for
 *   format, range and zero, but `PRECISION_EXCEEDS_SCALE` is not reported
 *   because no Scale exists to compare with; the row is rejected with
 *   `CURRENCY_UNSUPPORTED` either way.
 * - **External_ID.** Compared after trimming. Every row of the file with the
 *   correct field count and a shared non-blank External_ID gets
 *   `DUPLICATE_EXTERNAL_ID`, including rows rejected for other columns. The
 *   accepted External_ID is stored exactly as read.
 *
 * ## Zero amounts (financial invariant 6)
 *
 * - `reject` (default): `AMOUNT_ZERO` Row_Error; the row stays traceable.
 * - `accept-for-review`: the row is an accepted movement with Signed_Amount 0
 *   and review flag `AMOUNT_ZERO`. Its Direction follows the cells: Signed_Column
 *   Outflow when the text is `-0` XOR Invert_Sign, else Inflow; Debit_Credit_Columns
 *   the direction of the only non-blank cell, Inflow when both are non-blank;
 *   Absolute_With_Type the direction of the type value.
 *
 * ## Stored values (Requirements 5.9, 5.18, 4.11)
 *
 * Original_Values hold every cell of the row keyed by header name, both exactly
 * as read (`=1+2`, `+57`, `-x`, `@SUM` stay literal strings). Original_Amount_Text
 * is the cell the amount came from (the filled debit or credit cell), exactly as
 * read; Original_Reference and description are the cells exactly as read (empty
 * when unmapped). No amount passes through a JavaScript `number`.
 */

// ---------------------------------------------------------------- reference and IDs

/**
 * Normalized_Reference: Unicode NFKD, combining marks removed, upper-cased,
 * then every character outside A–Z and 0–9 removed. The result is ASCII
 * `[A-Z0-9]*`, so applying the function again returns it unchanged (idempotent).
 */
export function normalizeReference(text: string): string {
  return text
    .normalize("NFKD")
    .replace(/\p{M}/gu, "")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "");
}

/** Source kind as written in Movement_IDs. */
const SOURCE_PREFIX: Readonly<Record<MovementSource, string>> = Object.freeze({ bank: "BANK", ledger: "LEDGER" });

/**
 * Movement_ID (design §3.11): `BANK-` or `LEDGER-` followed by the lowercase
 * hex SHA-256 of the canonical JSON array
 * `[sourceKind, fileContentHash, profileFingerprint, rowNumber]`.
 * The same file read with the same profile always yields the same IDs; a
 * different profile yields different IDs.
 */
export function toMovementId(source: MovementSource, fileContentHash: string, profileFingerprint: string, rowNumber: number): string {
  const kind = SOURCE_PREFIX[source];
  return `${kind}-${hashParts([kind, fileContentHash, profileFingerprint, String(rowNumber)])}`;
}

// ---------------------------------------------------------------- re-normalization

function directionOfSign(minorUnits: bigint, fallback: Direction): Direction {
  return minorUnits > 0n ? "Inflow" : minorUnits < 0n ? "Outflow" : fallback;
}

/**
 * Re-normalizes an accepted movement from its own stored values: the
 * Normalized_Reference from the Original_Reference, the Direction from the
 * sign of the Signed_Amount (kept for a zero amount), and the `AMOUNT_ZERO`
 * review flag for a zero amount. For a movement produced by `normalizeRows`
 * the result is deep-equal to the input (Requirement 5.13). Returns a new object.
 */
export function normalizeMovement(movement: Movement): Movement {
  const { reviewFlags, ...rest } = movement;
  const zero = movement.signedAmount.minorUnits === 0n;
  const flags = new Set(reviewFlags ?? []);
  if (zero) flags.add("AMOUNT_ZERO");
  const normalized: Movement = {
    ...rest,
    signedAmount: { ...movement.signedAmount },
    direction: directionOfSign(movement.signedAmount.minorUnits, movement.direction),
    normalizedReference: normalizeReference(movement.originalReference),
    originalValues: Object.fromEntries(Object.entries(movement.originalValues)),
  };
  if (flags.size > 0) normalized.reviewFlags = [...flags].sort();
  return normalized;
}

// ---------------------------------------------------------------- normalizeRows

export interface NormalizeContext {
  /** Lowercase hex SHA-256 of the file bytes, part of every Movement_ID. */
  readonly fileContentHash: string;
  /** Account_Scope_ID of the import; defaults to the profile's default. */
  readonly accountScopeId?: string;
  /** Currency_Table of the process; defaults to `DEFAULT_CURRENCY_TABLE`. */
  readonly currencyTable?: CurrencyTable;
}

export interface NormalizedRows {
  /** Accepted movements in file order. */
  readonly movements: Movement[];
  /** Row_Errors ordered by row number, then header column order. */
  readonly rowErrors: RowError[];
  /** Number of data rows rejected (each has at least one Row_Error). */
  readonly rejectedRows: number;
  /** Profile fingerprint used in the Movement_IDs. */
  readonly profileFingerprint: string;
}

export type NormalizeErrorCode = "FORMAT_PROFILE_INVALID" | "IMPORT_PROFILE_INVALID" | "MAPPING_INCOMPLETE";

type ColumnIndexes = Partial<Record<CanonicalField, number>>;

/** One cell-level problem before it becomes a Row_Error. */
interface CellError {
  readonly column: number | undefined;
  readonly code: RowErrorCode;
}

type CellAmount =
  | { readonly kind: "blank" }
  | { readonly kind: "value"; readonly minorUnits: bigint; readonly negative: boolean }
  | { readonly kind: "error"; readonly code: RowErrorCode }
  /** Precision cannot be judged because the currency, and so its Scale, is unsupported. */
  | { readonly kind: "unknown" };

const MESSAGES: Readonly<Record<RowErrorCode, string>> = Object.freeze({
  COLUMN_COUNT_MISMATCH: "The row has a different number of fields than the header row.",
  REQUIRED_VALUE_MISSING: "A required value is missing.",
  DATE_INVALID: "The date cannot be parsed with the configured date format or does not exist.",
  AMOUNT_FORMAT_INVALID: "The amount does not match the configured decimal and thousands separators.",
  AMOUNT_OUT_OF_RANGE: "The amount text exceeds 40 characters or 15 integer digits.",
  PRECISION_EXCEEDS_SCALE: "The amount has more fractional digits than the currency scale.",
  AMOUNT_ZERO: "The normalized amount is zero.",
  DEBIT_CREDIT_BOTH_FILLED: "Both the debit and the credit cell are filled.",
  DEBIT_CREDIT_BOTH_EMPTY: "Neither the debit nor the credit cell is filled.",
  NEGATIVE_IN_ABSOLUTE_COLUMN: "A debit, credit or absolute amount column holds a negative value.",
  UNKNOWN_MOVEMENT_TYPE: "The movement type is in neither the inflow nor the outflow type values.",
  CURRENCY_UNSUPPORTED: "The currency is not in the currency table.",
  DUPLICATE_EXTERNAL_ID: "The external ID is shared with another row of the file.",
});

/** Scale used to parse an amount when the currency is unsupported: the largest, so only precision is undecidable. */
const MAX_SCALE: Scale = 4;

function isBlank(text: string): boolean {
  return text.trim() === "";
}

function resolveColumns(profile: ImportProfile, header: readonly string[]): ColumnIndexes {
  const indexes: ColumnIndexes = {};
  const mapping: ColumnMapping = profile.mapping;
  for (const field of fieldsUsedBy(profile.layout)) {
    const name = mapping[field];
    if (name === undefined) continue;
    const index = columnIndex(header, name);
    if (index !== undefined) indexes[field] = index;
  }
  return indexes;
}

/**
 * Normalizes the data rows of a parsed CSV with an Import_Profile (see module
 * documentation). The profile's Format_Profile, Sign_Convention and
 * Column_Mapping (against the header row) are checked first; a failure returns
 * the profile-level error code and no rows. Deterministic; never throws.
 */
export function normalizeRows(parsed: ParsedCsv, profile: ImportProfile, context: NormalizeContext): Result<NormalizedRows, NormalizeErrorCode> {
  const format = checkFormatProfile(profile.format);
  if (!format.ok) return format;
  const sign = checkSignConvention(profile.layout, profile.sign);
  if (!sign.ok) return sign;
  const header = parsed.header.fields;
  const mapping = checkColumnMapping(profile.mapping, profile.layout, header);
  if (!mapping.ok) return mapping;

  const table = context.currencyTable ?? DEFAULT_CURRENCY_TABLE;
  const accountScopeId = context.accountScopeId ?? profile.defaultAccountScopeId;
  const fingerprint = profileFingerprint(profile, accountScopeId);
  const columns = resolveColumns(profile, header);
  const cell = (row: CsvRow, field: CanonicalField): string => {
    const index = columns[field];
    return index === undefined ? "" : (row.fields[index] ?? "");
  };

  // External_IDs shared by two or more rows with the correct field count.
  const externalIdCounts = new Map<string, number>();
  if (columns.externalId !== undefined) {
    for (const row of parsed.rows) {
      if (row.fields.length !== header.length) continue;
      const key = cell(row, "externalId").trim();
      if (key !== "") externalIdCounts.set(key, (externalIdCounts.get(key) ?? 0) + 1);
    }
  }

  const inflowTypes = new Set((profile.sign.inflowTypeValues ?? []).map(typeValueKey));
  const outflowTypes = new Set((profile.sign.outflowTypeValues ?? []).map(typeValueKey));
  const acceptZero = profile.zeroAmountPolicy === "accept-for-review";

  const parseCell = (text: string, scale: Scale | undefined): CellAmount => {
    if (isBlank(text)) return { kind: "blank" };
    const result = parseAmount(text, profile.format, scale ?? MAX_SCALE);
    if (result.ok) return { kind: "value", minorUnits: result.value.minorUnits, negative: result.value.negative };
    if (result.error === "PRECISION_EXCEEDS_SCALE") return scale === undefined ? { kind: "unknown" } : { kind: "error", code: result.error };
    // FORMAT_PROFILE_INVALID cannot occur: the Format_Profile was checked above.
    return { kind: "error", code: result.error === "FORMAT_PROFILE_INVALID" ? "AMOUNT_FORMAT_INVALID" : result.error };
  };

  const movements: Movement[] = [];
  const rowErrors: RowError[] = [];
  let rejectedRows = 0;

  for (const row of parsed.rows) {
    if (row.fields.length !== header.length) {
      rejectedRows += 1;
      rowErrors.push({ rowNumber: row.rowNumber, code: "COLUMN_COUNT_MISMATCH", message: MESSAGES.COLUMN_COUNT_MISMATCH });
      continue;
    }
    const errors: CellError[] = [];
    const fail = (field: CanonicalField | undefined, code: RowErrorCode): void => {
      errors.push({ column: field === undefined ? undefined : columns[field], code });
    };

    // date
    const dateText = cell(row, "date");
    let date: string | undefined;
    if (isBlank(dateText)) fail("date", "REQUIRED_VALUE_MISSING");
    else {
      const parsedDate = parseDate(dateText, profile.format.dateFormat);
      if (parsedDate.ok) date = parsedDate.value;
      else fail("date", "DATE_INVALID");
    }

    // currency (needed for the Scale of the amount)
    const currencyText = columns.currency === undefined ? "" : cell(row, "currency");
    const currency: CurrencyCode = isBlank(currencyText) ? profile.defaultCurrency : currencyText.trim().toUpperCase();
    const scaleLookup = table.scaleOf(currency);
    const scale = scaleLookup.ok ? scaleLookup.value : undefined;

    // amount, sign and direction per Amount_Layout
    let minorUnits: bigint | undefined;
    let direction: Direction | undefined;
    let amountText = "";
    switch (profile.layout) {
      case "Signed_Column": {
        const text = cell(row, "amount");
        const amount = parseCell(text, scale);
        if (amount.kind === "blank") fail("amount", "REQUIRED_VALUE_MISSING");
        else if (amount.kind === "error") fail("amount", amount.code);
        else if (amount.kind === "value") {
          const invert = profile.sign.invertSign ?? false;
          if (amount.minorUnits === 0n && !acceptZero) fail("amount", "AMOUNT_ZERO");
          else {
            minorUnits = invert ? -amount.minorUnits : amount.minorUnits;
            direction = directionOfSign(minorUnits, amount.negative !== invert ? "Outflow" : "Inflow");
            amountText = text;
          }
        }
        break;
      }
      case "Absolute_With_Type": {
        const text = cell(row, "amount");
        const amount = parseCell(text, scale);
        let magnitude: bigint | undefined;
        if (amount.kind === "blank") fail("amount", "REQUIRED_VALUE_MISSING");
        else if (amount.kind === "error") fail("amount", amount.code);
        else if (amount.kind === "value") {
          if (amount.minorUnits === 0n && !acceptZero) fail("amount", "AMOUNT_ZERO");
          else if (amount.minorUnits < 0n) fail("amount", "NEGATIVE_IN_ABSOLUTE_COLUMN");
          else magnitude = amount.minorUnits;
        }
        const typeText = cell(row, "movementType");
        let typeDirection: Direction | undefined;
        if (isBlank(typeText)) fail("movementType", "REQUIRED_VALUE_MISSING");
        else {
          const key = typeValueKey(typeText);
          if (inflowTypes.has(key)) typeDirection = "Inflow";
          else if (outflowTypes.has(key)) typeDirection = "Outflow";
          else fail("movementType", "UNKNOWN_MOVEMENT_TYPE");
        }
        if (magnitude !== undefined && typeDirection !== undefined) {
          minorUnits = typeDirection === "Inflow" ? magnitude : -magnitude;
          direction = typeDirection;
          amountText = text;
        }
        break;
      }
      case "Debit_Credit_Columns": {
        const inflowColumn = profile.sign.inflowColumn ?? "debit";
        const cells = (["debit", "credit"] as const).map((field) => {
          const text = cell(row, field);
          const cellDirection: Direction = field === inflowColumn ? "Inflow" : "Outflow";
          return { field, text, amount: parseCell(text, scale), direction: cellDirection };
        });
        let cellFailed = false;
        let undecidable = false;
        for (const entry of cells) {
          if (entry.amount.kind === "error") {
            fail(entry.field, entry.amount.code);
            cellFailed = true;
          } else if (entry.amount.kind === "unknown") undecidable = true;
        }
        if (cellFailed || undecidable) break;
        const filled = cells.filter((entry) => entry.amount.kind === "value" && entry.amount.minorUnits !== 0n);
        const zeroCells = cells.filter((entry) => entry.amount.kind === "value" && entry.amount.minorUnits === 0n);
        const [first] = filled;
        if (filled.length === 0) {
          const [zero] = zeroCells;
          if (zero === undefined) {
            for (const entry of cells) fail(entry.field, "DEBIT_CREDIT_BOTH_EMPTY");
          } else if (!acceptZero) {
            for (const entry of zeroCells) fail(entry.field, "AMOUNT_ZERO");
          } else {
            minorUnits = 0n;
            direction = zeroCells.length === 1 ? zero.direction : "Inflow";
            amountText = zero.text;
          }
        } else if (filled.length === 2) {
          for (const entry of filled) fail(entry.field, "DEBIT_CREDIT_BOTH_FILLED");
        } else if (first !== undefined && first.amount.kind === "value") {
          if (first.amount.minorUnits < 0n) fail(first.field, "NEGATIVE_IN_ABSOLUTE_COLUMN");
          else {
            minorUnits = first.direction === "Inflow" ? first.amount.minorUnits : -first.amount.minorUnits;
            direction = first.direction;
            amountText = first.text;
          }
        }
        break;
      }
    }

    // reference and description: at least one must be non-blank
    const referenceText = cell(row, "reference");
    const descriptionText = cell(row, "description");
    if (isBlank(referenceText) && isBlank(descriptionText)) {
      if (columns.reference !== undefined) fail("reference", "REQUIRED_VALUE_MISSING");
      if (columns.description !== undefined) fail("description", "REQUIRED_VALUE_MISSING");
    }

    if (scale === undefined) fail(columns.currency === undefined ? undefined : "currency", "CURRENCY_UNSUPPORTED");

    const externalIdText = cell(row, "externalId");
    const externalKey = externalIdText.trim();
    if (externalKey !== "" && (externalIdCounts.get(externalKey) ?? 0) > 1) fail("externalId", "DUPLICATE_EXTERNAL_ID");

    if (errors.length > 0 || date === undefined || minorUnits === undefined || direction === undefined || scale === undefined) {
      rejectedRows += 1;
      const ordered = [...errors].sort((a, b) => (a.column ?? Number.MAX_SAFE_INTEGER) - (b.column ?? Number.MAX_SAFE_INTEGER));
      for (const error of ordered) {
        const rowError: RowError = { rowNumber: row.rowNumber, code: error.code, message: MESSAGES[error.code] };
        if (error.column !== undefined) {
          rowError.column = header[error.column] ?? "";
          rowError.originalValue = row.fields[error.column] ?? "";
        } else if (error.code === "CURRENCY_UNSUPPORTED") {
          rowError.originalValue = currency;
        }
        rowErrors.push(rowError);
      }
      continue;
    }

    const movement: Movement = {
      movementId: toMovementId(profile.source, context.fileContentHash, fingerprint, row.rowNumber),
      accountScopeId,
      date,
      signedAmount: { minorUnits, currency, scale },
      direction,
      originalAmountText: amountText,
      originalReference: referenceText,
      normalizedReference: normalizeReference(referenceText),
      description: descriptionText,
      originalValues: Object.fromEntries(header.map((name, index) => [name, row.fields[index] ?? ""])),
      sourceRowNumber: row.rowNumber,
    };
    if (externalKey !== "") movement.externalId = externalIdText;
    if (minorUnits === 0n) movement.reviewFlags = ["AMOUNT_ZERO"];
    movements.push(movement);
  }

  return ok({ movements, rowErrors, rejectedRows, profileFingerprint: fingerprint });
}
